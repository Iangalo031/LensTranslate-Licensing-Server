import { NextRequest, NextResponse } from "next/server";
import { sql } from "../../../lib/db";
import { hashDeviceId } from "../../../lib/crypto";
import { bearerToken, jsonError, readJson } from "../../../lib/http";
import { effectiveEntitlement, LicenseRow } from "../../../lib/license";
import { translateWithLingvanex } from "../../../lib/lingvanex";
import { DEFAULT_MONTHLY_TRIAL_POOL_CHARACTER_LIMIT, STANDARD_FREE_TRIAL_CHARACTER_LIMIT } from "../../../lib/trial";
import { verifyDeviceToken } from "../../../lib/tokens";

export const runtime = "nodejs";

const MAX_TEXTS = 100;
const MAX_CHARS = 100_000;
const MAX_REQUESTS_PER_MINUTE = 90;

function positiveEnvironmentInteger(name: string, fallback: number): number {
  const parsed = Number(process.env[name] ?? "");
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

// This is the company-wide free-trial budget, not a customer quota. Set it to
// the exact number of characters the business can fund each month. The default
// of 4M limits free usage to roughly $20 of Lingvanex cost at $5/M characters.
const MONTHLY_TRIAL_POOL_CHARACTER_LIMIT = positiveEnvironmentInteger(
  "LENS_FREE_TRIAL_POOL_MONTHLY_CHARACTERS",
  DEFAULT_MONTHLY_TRIAL_POOL_CHARACTER_LIMIT,
);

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
  code?: "MONTHLY_QUOTA_EXCEEDED" | "TRIAL_QUOTA_EXCEEDED" | "TRIAL_POOL_EXHAUSTED";
  message?: string;
  scope?: "monthly" | "trial";
}) {
  const {
    plan,
    licenseLast4,
    charactersUsed,
    characterLimit,
    requestCharacters,
    code = "MONTHLY_QUOTA_EXCEEDED",
    message,
    scope = "monthly",
  } = args;
  const attempted = charactersUsed + requestCharacters;
  const error = message ?? `Quota check: ${charactersUsed.toLocaleString()} / ${characterLimit.toLocaleString()} used; this request is ${requestCharacters.toLocaleString()} chars (would become ${attempted.toLocaleString()}). Plan ${plan}; license •••• ${licenseLast4}.`;
  const response = NextResponse.json(
    {
      error,
      code,
      quota: {
        charactersUsed,
        characterLimit,
        requestCharacters,
        attemptedCharacters: attempted,
        scope,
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
  response.headers.set("X-LensTranslate-Gateway", "v35-verified-trial");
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
    console.error("Gateway failed to refund reserved paid usage", error);
  }
}

async function refundReservedTrialUsage(licenseId: string, periodMonth: string, chars: number) {
  try {
    await sql`
      SELECT refund_lens_trial_quota(${licenseId}::uuid, ${periodMonth}, ${chars})
    `;
  } catch (error) {
    console.error("Gateway failed to refund reserved trial usage", error);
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

  // Warm the same database tables used by a real request without spending a
  // character or calling Lingvanex. It keeps the first live OCR translation
  // responsive when Neon was idle.
  if (body.warmup === true) {
    const warmDeviceId = String(body.deviceId ?? "").trim();
    if (!warmDeviceId || hashDeviceId(warmDeviceId) !== token.deviceHash) {
      return jsonError("This session belongs to a different device.", 403);
    }

    const warmDbStarted = performance.now();
    const warmRows = await sql`
      SELECT
        l.id,
        CASE
          WHEN l.plan_code = 'trial' THEN COALESCE(tu.characters_used, 0)::bigint
          ELSE COALESCE(u.characters_used, 0)::bigint
        END AS characters_used
      FROM devices d
      JOIN licenses l ON l.id = d.license_id
      LEFT JOIN usage_months u
        ON u.license_id = l.id AND u.period_month = ${currentPeriodMonth()}
      LEFT JOIN trial_usage tu
        ON tu.license_id = l.id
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
        version: "v35-verified-trial",
        dbWarmMs: Math.round(warmDbMs),
        totalMs: Math.round(totalMs),
      },
    });
    response.headers.set("Server-Timing", `dbwarm;dur=${warmDbMs.toFixed(1)}, total;dur=${totalMs.toFixed(1)}`);
    response.headers.set("X-LensTranslate-Gateway", "v35-verified-trial");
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

  // One Neon round-trip atomically increments the per-device rate counter,
  // checks entitlement, and reserves either a paid monthly allowance or the
  // lifetime trial allowance plus the business-wide trial pool.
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
        l.trial_expires_at,
        l.license_key_last4,
        COALESCE(u.characters_used, 0)::bigint AS characters_used_before,
        COALESCE(tu.characters_used, 0)::bigint AS trial_characters_used_before,
        (l.plan_code = 'trial') AS is_trial,
        (
          l.plan_code <> 'trial'
          OR (l.trial_expires_at IS NOT NULL AND l.trial_expires_at > now())
        ) AS trial_window_active,
        CASE
          WHEN l.plan_code = 'trial' THEN CASE
            WHEN l.character_limit_override = 30000 THEN 30000
            ELSE ${STANDARD_FREE_TRIAL_CHARACTER_LIMIT}
          END
          ELSE COALESCE(
            l.character_limit_override,
            CASE l.plan_code
              WHEN 'pro_monthly' THEN 250000
              WHEN 'pro_annual' THEN 250000
              WHEN 'power_monthly' THEN 1000000
              WHEN 'power_annual' THEN 1000000
              ELSE 0
            END
          )
        END::bigint AS effective_character_limit,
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
          AND (
            l.plan_code <> 'trial'
            OR (l.trial_expires_at IS NOT NULL AND l.trial_expires_at > now())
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
      LEFT JOIN trial_usage tu
        ON tu.license_id = l.id
      LIMIT 1
    ),
    reserve_trial AS (
      SELECT
        reservation.reserved,
        reservation.reason,
        reservation.user_characters_used,
        reservation.pool_characters_reserved
      FROM ctx
      CROSS JOIN LATERAL reserve_lens_trial_quota(
        (
          ctx.is_trial
          AND ctx.request_count <= ${MAX_REQUESTS_PER_MINUTE}
          AND ctx.sql_entitlement_active
        ),
        ctx.id::uuid,
        ${periodMonth},
        ${chars},
        ctx.effective_character_limit,
        ${MONTHLY_TRIAL_POOL_CHARACTER_LIMIT}
      ) AS reservation
      WHERE ctx.is_trial
        AND ctx.request_count <= ${MAX_REQUESTS_PER_MINUTE}
        AND ctx.sql_entitlement_active
    ),
    reserve_paid AS (
      INSERT INTO usage_months (license_id, period_month, characters_used, updated_at)
      SELECT id, ${periodMonth}, ${chars}, now()
      FROM ctx
      WHERE request_count <= ${MAX_REQUESTS_PER_MINUTE}
        AND NOT is_trial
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
      (SELECT characters_used FROM reserve_paid LIMIT 1)::bigint AS reserved_characters_used,
      (SELECT reserved FROM reserve_trial LIMIT 1) AS trial_reserved,
      (SELECT reason FROM reserve_trial LIMIT 1) AS trial_reservation_reason,
      (SELECT user_characters_used FROM reserve_trial LIMIT 1)::bigint AS trial_characters_used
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
    is_trial: boolean;
    trial_window_active: boolean;
    trial_characters_used_before: number | string;
    trial_reserved: boolean | null;
    trial_reservation_reason: string | null;
    trial_characters_used: number | string | null;
  };

  if (Number(context.request_count ?? 1) > MAX_REQUESTS_PER_MINUTE) {
    return jsonError("Too many translation requests. Please slow down briefly.", 429);
  }

  if (context.is_trial && !context.trial_window_active) {
    return jsonError("Your 7-day free trial has ended. Upgrade to continue translating live.", 403);
  }

  const entitlement = effectiveEntitlement(context);
  if (!entitlement.active || !context.sql_entitlement_active) {
    return jsonError(entitlement.message || "This subscription is not active.", 403);
  }

  const characterLimit = Number(context.effective_character_limit ?? entitlement.characterLimit);
  const currentUsage = context.is_trial
    ? Number(context.trial_characters_used_before ?? 0)
    : Number(context.characters_used_before ?? 0);

  if (context.is_trial && context.trial_reserved !== true) {
    const exhaustedPool = context.trial_reservation_reason === "trial_pool_exhausted";
    return quotaErrorResponse({
      plan: entitlement.plan,
      licenseLast4: String(context.license_key_last4 ?? "????"),
      charactersUsed: currentUsage,
      characterLimit,
      requestCharacters: chars,
      code: exhaustedPool ? "TRIAL_POOL_EXHAUSTED" : "TRIAL_QUOTA_EXCEEDED",
      scope: "trial",
      message: exhaustedPool
        ? "Free-trial capacity is temporarily full. Please try again next month or upgrade to Pro."
        : `Your ${characterLimit.toLocaleString()}-character free trial allowance is exhausted. Upgrade to continue translating live.`,
    });
  }

  const reservedRaw = context.reserved_characters_used;
  if (!context.is_trial && (reservedRaw === null || reservedRaw === undefined)) {
    return quotaErrorResponse({
      plan: entitlement.plan,
      licenseLast4: String(context.license_key_last4 ?? "????"),
      charactersUsed: currentUsage,
      characterLimit,
      requestCharacters: chars,
    });
  }

  const charactersUsed = context.is_trial
    ? Number(context.trial_characters_used)
    : Number(reservedRaw);
  const devicesActive = Number(context.devices_active ?? 0);

  const providerStarted = performance.now();
  let translations: string[];
  try {
    translations = await translateWithLingvanex({ texts, sourceLanguage, targetLanguage });
  } catch (error) {
    if (context.is_trial) await refundReservedTrialUsage(String(context.id), periodMonth, chars);
    else await refundReservedUsage(String(context.id), periodMonth, chars);
    console.error("Lingvanex provider failure", error instanceof Error ? error.message : "unknown");
    return jsonError("Translation service is temporarily unavailable. Please try again.", 502);
  }
  const providerMs = performance.now() - providerStarted;

  if (translations.length !== texts.length) {
    if (context.is_trial) await refundReservedTrialUsage(String(context.id), periodMonth, chars);
    else await refundReservedUsage(String(context.id), periodMonth, chars);
    return jsonError("Translation service returned an incomplete response. Please try again.", 502);
  }

  const checkedAt = new Date().toISOString();
  const totalMs = performance.now() - totalStarted;
  const response = NextResponse.json({
    translations,
    license: {
      active: true,
      status: "active",
      plan: entitlement.plan,
      characterLimit,
      charactersUsed,
      deviceLimit: entitlement.deviceLimit,
      devicesActive,
      trialExpiresAt: context.is_trial ? context.trial_expires_at : null,
      checkedAt,
      message: entitlement.message,
    },
    timing: {
      version: "v35-verified-trial",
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
  response.headers.set("X-LensTranslate-Gateway", "v35-verified-trial");
  response.headers.set("Cache-Control", "no-store");
  return response;
}
