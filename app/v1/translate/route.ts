import { NextRequest, NextResponse } from "next/server";
import { sql } from "../../../lib/db";
import { hashDeviceId } from "../../../lib/crypto";
import { bearerToken, jsonError, readJson } from "../../../lib/http";
import { effectiveEntitlement, LicenseRow } from "../../../lib/license";
import { translateWithLingvanex } from "../../../lib/lingvanex";
import { verifyDeviceToken } from "../../../lib/tokens";

export const runtime = "nodejs";

const MAX_TEXTS = 100;
const MAX_CHARS = 100_000;
const MAX_REQUESTS_PER_MINUTE = 90;

function currentPeriodMonth(date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function minuteBucket(date = new Date()): string {
  const bucket = new Date(date);
  bucket.setUTCSeconds(0, 0);
  return bucket.toISOString();
}

function quotaErrorResponse(args: {
  plan: string;
  licenseLast4: string;
  charactersUsed: number;
  characterLimit: number;
  requestCharacters: number;
}) {
  const { plan, licenseLast4, charactersUsed, characterLimit, requestCharacters } = args;
  const attempted = charactersUsed + requestCharacters;
  const error = `Gateway v33 reserve quota check: ${charactersUsed.toLocaleString()} / ${characterLimit.toLocaleString()} used; this request is ${requestCharacters.toLocaleString()} chars (would become ${attempted.toLocaleString()}). Plan ${plan}; license •••• ${licenseLast4}.`;
  const response = NextResponse.json(
    {
      error,
      code: "MONTHLY_QUOTA_EXCEEDED",
      quota: {
        charactersUsed,
        characterLimit,
        requestCharacters,
        attemptedCharacters: attempted,
        phase: "reserve",
      },
      license: {
        active: true,
        status: "active",
        plan,
        characterLimit,
        charactersUsed,
        licenseLast4,
      },
    },
    { status: 403 },
  );
  response.headers.set("X-LensTranslate-Quota-Used", String(charactersUsed));
  response.headers.set("X-LensTranslate-Quota-Limit", String(characterLimit));
  response.headers.set("X-LensTranslate-License-Last4", licenseLast4);
  response.headers.set("X-LensTranslate-Gateway", "v33-neon-warm");
  response.headers.set("Cache-Control", "no-store");
  return response;
}

async function refundReservedUsage(licenseId: string, periodMonth: string, chars: number) {
  try {
    await sql`
      UPDATE usage_months
      SET characters_used = GREATEST(characters_used - ${chars}, 0), updated_at = now()
      WHERE license_id = ${licenseId}::uuid AND period_month = ${periodMonth}
    `;
  } catch (error) {
    console.error("Gateway v33 failed to refund reserved usage", error);
  }
}

export async function POST(request: NextRequest) {
  const totalStarted = performance.now();
  const token = verifyDeviceToken(bearerToken(request));
  if (!token) return jsonError("This device session is no longer valid. Activate LensTranslate again.", 401);

  let body: Record<string, unknown>;
  try {
    body = await readJson(request);
  } catch {
    return jsonError("Invalid request body.", 400);
  }

  // V33 Neon warm-up: use the SAME authenticated translate route and touch the
  // exact Neon tables/indexes used by real translations, but do not write
  // rate limits, reserve quota, or call Lingvanex. This wakes a suspended Neon
  // compute and warms the device/license/usage lookup before OCR produces the
  // first real request.
  if (body.warmup === true) {
    const warmDeviceId = String(body.deviceId ?? "").trim();
    if (!warmDeviceId || hashDeviceId(warmDeviceId) !== token.deviceHash) {
      return jsonError("This session belongs to a different device.", 403);
    }

    const warmDbStarted = performance.now();
    const warmRows = await sql`
      SELECT
        l.id,
        COALESCE(u.characters_used, 0)::bigint AS characters_used
      FROM devices d
      JOIN licenses l ON l.id = d.license_id
      LEFT JOIN usage_months u
        ON u.license_id = l.id AND u.period_month = ${currentPeriodMonth()}
      WHERE d.license_id = ${token.licenseId}::uuid
        AND d.device_hash = ${token.deviceHash}
        AND d.revoked_at IS NULL
      LIMIT 1
    `;
    const warmDbMs = performance.now() - warmDbStarted;
    const totalMs = performance.now() - totalStarted;
    const response = NextResponse.json({
      ok: true,
      warm: true,
      deviceActive: warmRows.length > 0,
      timing: {
        version: "v33-neon-warm",
        dbWarmMs: Math.round(warmDbMs),
        totalMs: Math.round(totalMs),
      },
    });
    response.headers.set(
      "Server-Timing",
      `dbwarm;dur=${warmDbMs.toFixed(1)}, total;dur=${totalMs.toFixed(1)}`,
    );
    response.headers.set("X-LensTranslate-Gateway", "v33-neon-warm");
    response.headers.set("Cache-Control", "no-store");
    return response;
  }

  const provider = String(body.provider ?? "lingvanex").toLowerCase();
  const sourceLanguage = String(body.sourceLanguage ?? "").trim();
  const targetLanguage = String(body.targetLanguage ?? "").trim();
  const deviceId = String(body.deviceId ?? "").trim();
  const texts = Array.isArray(body.texts) ? body.texts.map((value) => String(value)) : [];

  if (provider !== "lingvanex") return jsonError("Unsupported translation provider.", 400);
  if (!deviceId || !sourceLanguage || !targetLanguage || !texts.length) return jsonError("Missing translation fields.", 400);
  if (texts.length > MAX_TEXTS) return jsonError("Too many text blocks in one translation request.", 413);

  const deviceHash = hashDeviceId(deviceId);
  if (deviceHash !== token.deviceHash) return jsonError("This session belongs to a different device.", 403);

  const chars = texts.reduce((sum, value) => sum + value.length, 0);
  if (chars <= 0 || chars > MAX_CHARS) return jsonError("Translation request is too large.", 413);

  const periodMonth = currentPeriodMonth();
  const reserveStarted = performance.now();

  // V33 CRITICAL PATH (Neon pre-warmed on startup/resume):
  // One Neon round-trip does all of the following atomically:
  //   1) durable per-minute rate count
  //   2) active device + license lookup
  //   3) entitlement/quota context
  //   4) character reservation with a concurrency-safe quota guard
  // Successful requests need NO database round-trip after Lingvanex.
  const rows = await sql`
    WITH rate AS (
      INSERT INTO request_rate_limits (device_hash, bucket_minute, request_count, updated_at)
      VALUES (${deviceHash}, ${minuteBucket()}::timestamptz, 1, now())
      ON CONFLICT (device_hash, bucket_minute)
      DO UPDATE SET request_count = request_rate_limits.request_count + 1, updated_at = now()
      RETURNING request_count
    ),
    ctx AS MATERIALIZED (
      SELECT
        r.request_count,
        l.id,
        l.plan_code,
        l.billing_status,
        l.billing_access_until,
        l.blocked,
        l.lifetime_access,
        l.manual_access_until,
        l.device_limit_override,
        l.character_limit_override,
        l.license_key_last4,
        COALESCE(u.characters_used, 0)::bigint AS characters_used_before,
        COALESCE(
          l.character_limit_override,
          CASE l.plan_code
            WHEN 'pro_monthly' THEN 250000
            WHEN 'pro_annual' THEN 250000
            WHEN 'power_monthly' THEN 1000000
            WHEN 'power_annual' THEN 1000000
            WHEN 'trial' THEN 25000
            ELSE 0
          END
        )::bigint AS effective_character_limit,
        (
          SELECT count(*)::int
          FROM devices d2
          WHERE d2.license_id = l.id AND d2.revoked_at IS NULL
        ) AS devices_active,
        (
          NOT l.blocked
          AND (
            l.lifetime_access
            OR (l.manual_access_until IS NOT NULL AND l.manual_access_until > now())
            OR (l.billing_access_until IS NOT NULL AND l.billing_access_until > now())
            OR lower(COALESCE(l.billing_status, '')) IN ('active', 'on_trial', 'trialing', 'past_due_grace')
          )
        ) AS sql_entitlement_active
      FROM rate r
      JOIN devices d
        ON d.license_id = ${token.licenseId}::uuid
       AND d.device_hash = ${deviceHash}
       AND d.revoked_at IS NULL
      JOIN licenses l ON l.id = d.license_id
      LEFT JOIN usage_months u
        ON u.license_id = l.id AND u.period_month = ${periodMonth}
      LIMIT 1
    ),
    reserve AS (
      INSERT INTO usage_months (license_id, period_month, characters_used, updated_at)
      SELECT id, ${periodMonth}, ${chars}, now()
      FROM ctx
      WHERE request_count <= ${MAX_REQUESTS_PER_MINUTE}
        AND sql_entitlement_active
        AND (effective_character_limit <= 0 OR ${chars} <= effective_character_limit)
      ON CONFLICT (license_id, period_month)
      DO UPDATE SET
        characters_used = usage_months.characters_used + EXCLUDED.characters_used,
        updated_at = now()
      WHERE
        (SELECT effective_character_limit FROM ctx LIMIT 1) <= 0
        OR usage_months.characters_used + EXCLUDED.characters_used <= (SELECT effective_character_limit FROM ctx LIMIT 1)
      RETURNING characters_used
    )
    SELECT
      ctx.*,
      (SELECT characters_used FROM reserve LIMIT 1)::bigint AS reserved_characters_used
    FROM ctx
    LIMIT 1
  `;
  const reserveMs = performance.now() - reserveStarted;

  if (!rows.length) return jsonError("This device is no longer active for this license.", 403);

  const context = rows[0] as unknown as LicenseRow & {
    request_count: number | string;
    characters_used_before: number | string;
    effective_character_limit: number | string;
    devices_active: number | string;
    sql_entitlement_active: boolean;
    reserved_characters_used: number | string | null;
  };

  if (Number(context.request_count ?? 1) > MAX_REQUESTS_PER_MINUTE) {
    return jsonError("Too many translation requests. Please slow down briefly.", 429);
  }

  const entitlement = effectiveEntitlement(context);
  if (!entitlement.active || !context.sql_entitlement_active) {
    return jsonError(entitlement.message || "This subscription is not active.", 403);
  }

  const currentUsage = Number(context.characters_used_before ?? 0);
  const reservedRaw = context.reserved_characters_used;
  if (reservedRaw === null || reservedRaw === undefined) {
    return quotaErrorResponse({
      plan: entitlement.plan,
      licenseLast4: String(context.license_key_last4 ?? "????"),
      charactersUsed: currentUsage,
      characterLimit: entitlement.characterLimit,
      requestCharacters: chars,
    });
  }

  const charactersUsed = Number(reservedRaw);
  const devicesActive = Number(context.devices_active ?? 0);

  const providerStarted = performance.now();
  let translations: string[];
  try {
    translations = await translateWithLingvanex({ texts, sourceLanguage, targetLanguage });
  } catch (error) {
    await refundReservedUsage(String(context.id), periodMonth, chars);
    console.error("Lingvanex provider failure", error instanceof Error ? error.message : "unknown");
    return jsonError("Translation service is temporarily unavailable. Please try again.", 502);
  }
  const providerMs = performance.now() - providerStarted;

  if (translations.length !== texts.length) {
    await refundReservedUsage(String(context.id), periodMonth, chars);
    return jsonError("Translation service returned an incomplete response. Please try again.", 502);
  }

  // No post-success DB write: quota was already reserved atomically above.
  // This removes the entire postflight Neon round-trip from user-visible latency.
  const checkedAt = new Date().toISOString();
  const totalMs = performance.now() - totalStarted;
  const response = NextResponse.json({
    translations,
    license: {
      active: true,
      status: "active",
      plan: entitlement.plan,
      characterLimit: entitlement.characterLimit,
      charactersUsed,
      deviceLimit: entitlement.deviceLimit,
      devicesActive,
      checkedAt,
      message: entitlement.message,
    },
    timing: {
      version: "v33-neon-warm",
      preMs: Math.round(reserveMs),
      reserveMs: Math.round(reserveMs),
      providerMs: Math.round(providerMs),
      postMs: 0,
      dbMs: Math.round(reserveMs),
      totalMs: Math.round(totalMs),
    },
  });
  response.headers.set(
    "Server-Timing",
    `reserve;dur=${reserveMs.toFixed(1)}, provider;dur=${providerMs.toFixed(1)}, total;dur=${totalMs.toFixed(1)}`,
  );
  response.headers.set("X-LensTranslate-Gateway", "v33-neon-warm");
  response.headers.set("Cache-Control", "no-store");
  return response;
}
