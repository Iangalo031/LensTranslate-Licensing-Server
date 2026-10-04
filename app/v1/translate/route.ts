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
  phase: "preflight" | "postflight";
}) {
  const { plan, licenseLast4, charactersUsed, characterLimit, requestCharacters, phase } = args;
  const attempted = charactersUsed + requestCharacters;
  const error = `LensTranslate quota check: ${charactersUsed.toLocaleString()} / ${characterLimit.toLocaleString()} used; this request is ${requestCharacters.toLocaleString()} chars (would become ${attempted.toLocaleString()}). Plan ${plan}; license •••• ${licenseLast4}.`;
  const response = NextResponse.json(
    {
      error,
      code: "MONTHLY_QUOTA_EXCEEDED",
      quota: {
        charactersUsed,
        characterLimit,
        requestCharacters,
        attemptedCharacters: attempted,
        phase,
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
  return response;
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

  // V30 ultra-fast preflight: the durable rate limiter, device validation,
  // license entitlement context, current usage and active-device count are all
  // resolved in ONE Neon round-trip. No stale entitlement cache is used.
  const preStarted = performance.now();
  const rows = await sql`
    WITH rate AS (
      INSERT INTO request_rate_limits (device_hash, bucket_minute, request_count, updated_at)
      VALUES (${deviceHash}, ${minuteBucket()}::timestamptz, 1, now())
      ON CONFLICT (device_hash, bucket_minute)
      DO UPDATE SET request_count = request_rate_limits.request_count + 1, updated_at = now()
      RETURNING request_count
    )
    SELECT
      r.request_count,
      l.*,
      c.email,
      c.display_name,
      COALESCE(u.characters_used, 0)::bigint AS characters_used,
      (
        SELECT count(*)::int
        FROM devices d2
        WHERE d2.license_id = l.id AND d2.revoked_at IS NULL
      ) AS devices_active
    FROM rate r
    JOIN devices d
      ON d.license_id = ${token.licenseId}::uuid
     AND d.device_hash = ${deviceHash}
     AND d.revoked_at IS NULL
    JOIN licenses l ON l.id = d.license_id
    JOIN customers c ON c.id = l.customer_id
    LEFT JOIN usage_months u
      ON u.license_id = l.id AND u.period_month = ${periodMonth}
    LIMIT 1
  `;
  const preMs = performance.now() - preStarted;

  if (!rows.length) return jsonError("This device is no longer active for this license.", 403);
  const context = rows[0] as unknown as LicenseRow & {
    request_count: number | string;
    characters_used: number | string;
    devices_active: number | string;
  };

  if (Number(context.request_count ?? 1) > MAX_REQUESTS_PER_MINUTE) {
    return jsonError("Too many translation requests. Please slow down briefly.", 429);
  }

  const entitlement = effectiveEntitlement(context);
  if (!entitlement.active) return jsonError(entitlement.message, 403);

  const currentUsage = Number(context.characters_used ?? 0);
  const devicesActive = Number(context.devices_active ?? 0);
  if (entitlement.characterLimit > 0 && currentUsage + chars > entitlement.characterLimit) {
    return quotaErrorResponse({
      plan: entitlement.plan,
      licenseLast4: String(context.license_key_last4 ?? "????"),
      charactersUsed: currentUsage,
      characterLimit: entitlement.characterLimit,
      requestCharacters: chars,
      phase: "preflight",
    });
  }

  const providerStarted = performance.now();
  let translations: string[];
  try {
    translations = await translateWithLingvanex({ texts, sourceLanguage, targetLanguage });
  } catch (error) {
    console.error("Lingvanex provider failure", error instanceof Error ? error.message : "unknown");
    return jsonError("Translation service is temporarily unavailable. Please try again.", 502);
  }
  const providerMs = performance.now() - providerStarted;

  if (translations.length !== texts.length) {
    return jsonError("Translation service returned an incomplete response. Please try again.", 502);
  }

  // V30 ultra-fast postflight: usage accounting + occasional device heartbeat
  // happen in ONE Neon round-trip. The quota guard is repeated atomically so
  // multiple serverless instances cannot silently overrun a paid plan limit.
  const postStarted = performance.now();
  const postRows = await sql`
    WITH usage AS (
      INSERT INTO usage_months (license_id, period_month, characters_used, updated_at)
      SELECT ${context.id}::uuid, ${periodMonth}, ${chars}, now()
      WHERE ${entitlement.characterLimit} <= 0 OR ${chars} <= ${entitlement.characterLimit}
      ON CONFLICT (license_id, period_month)
      DO UPDATE SET
        characters_used = usage_months.characters_used + EXCLUDED.characters_used,
        updated_at = now()
      WHERE ${entitlement.characterLimit} <= 0
         OR usage_months.characters_used + EXCLUDED.characters_used <= ${entitlement.characterLimit}
      RETURNING characters_used
    ),
    heartbeat AS (
      UPDATE devices
      SET last_seen_at = now()
      WHERE license_id = ${context.id}::uuid
        AND device_hash = ${deviceHash}
        AND last_seen_at < now() - interval '5 minutes'
      RETURNING 1
    )
    SELECT
      (SELECT characters_used FROM usage LIMIT 1)::bigint AS characters_used,
      EXISTS(SELECT 1 FROM heartbeat) AS heartbeat_updated
  `;
  const postMs = performance.now() - postStarted;

  const charactersUsedRaw = postRows[0]?.characters_used;
  if (charactersUsedRaw === null || charactersUsedRaw === undefined) {
    // A concurrent request may have consumed the remaining quota between the
    // preflight and this atomic update. Re-read once so the error reports the
    // actual durable server-side value instead of a stale badge value.
    const latestUsageRows = await sql`
      SELECT COALESCE(characters_used, 0)::bigint AS characters_used
      FROM usage_months
      WHERE license_id = ${context.id}::uuid AND period_month = ${periodMonth}
      LIMIT 1
    `;
    const latestUsage = Number(latestUsageRows[0]?.characters_used ?? currentUsage);
    return quotaErrorResponse({
      plan: entitlement.plan,
      licenseLast4: String(context.license_key_last4 ?? "????"),
      charactersUsed: latestUsage,
      characterLimit: entitlement.characterLimit,
      requestCharacters: chars,
      phase: "postflight",
    });
  }
  const charactersUsed = Number(charactersUsedRaw);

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
      version: "v30.1-quota-sync",
      preMs: Math.round(preMs),
      providerMs: Math.round(providerMs),
      postMs: Math.round(postMs),
      dbMs: Math.round(preMs + postMs),
      totalMs: Math.round(totalMs),
    },
  });
  response.headers.set(
    "Server-Timing",
    `pre;dur=${preMs.toFixed(1)}, provider;dur=${providerMs.toFixed(1)}, post;dur=${postMs.toFixed(1)}, total;dur=${totalMs.toFixed(1)}`,
  );
  response.headers.set("X-LensTranslate-Gateway", "v30.1-quota-sync");
  return response;
}
