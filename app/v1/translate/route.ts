import { NextRequest, NextResponse } from "next/server";
import { sql } from "../../../lib/db";
import { hashDeviceId } from "../../../lib/crypto";
import { bearerToken, jsonError, readJson } from "../../../lib/http";
import { addUsage, effectiveEntitlement, LicenseRow } from "../../../lib/license";
import { translateWithLingvanex } from "../../../lib/lingvanex";
import { enforceDeviceRateLimit } from "../../../lib/rate-limit";
import { verifyDeviceToken } from "../../../lib/tokens";

export const runtime = "nodejs";

const MAX_TEXTS = 100;
const MAX_CHARS = 100_000;

function currentPeriodMonth(date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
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

  // Keep the original, proven rate-limit helper.
  const rateStarted = performance.now();
  const rateAllowed = await enforceDeviceRateLimit(deviceHash);
  const rateMs = performance.now() - rateStarted;
  if (!rateAllowed) return jsonError("Too many translation requests. Please slow down briefly.", 429);

  // Reliable fast path: device validation + license + current usage + active
  // device count are fetched in one query using the existing schema.
  const periodMonth = currentPeriodMonth();
  const contextStarted = performance.now();
  const rows = await sql`
    SELECT
      l.*,
      c.email,
      c.display_name,
      COALESCE(u.characters_used, 0)::bigint AS characters_used,
      (
        SELECT count(*)::int
        FROM devices d2
        WHERE d2.license_id = l.id AND d2.revoked_at IS NULL
      ) AS devices_active
    FROM devices d
    JOIN licenses l ON l.id = d.license_id
    JOIN customers c ON c.id = l.customer_id
    LEFT JOIN usage_months u
      ON u.license_id = l.id AND u.period_month = ${periodMonth}
    WHERE d.license_id = ${token.licenseId}::uuid
      AND d.device_hash = ${deviceHash}
      AND d.revoked_at IS NULL
    LIMIT 1
  `;
  const contextMs = performance.now() - contextStarted;

  if (!rows.length) return jsonError("This device is no longer active for this license.", 403);
  const context = rows[0] as unknown as LicenseRow & {
    characters_used: number | string;
    devices_active: number | string;
  };

  const entitlement = effectiveEntitlement(context);
  if (!entitlement.active) return jsonError(entitlement.message, 403);

  const currentUsage = Number(context.characters_used ?? 0);
  const devicesActive = Number(context.devices_active ?? 0);
  if (entitlement.characterLimit > 0 && currentUsage + chars > entitlement.characterLimit) {
    return jsonError("Your monthly LensTranslate character allowance has been reached.", 403);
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

  // Preserve original proven addUsage helper. Heartbeat runs in parallel so it
  // does not add another sequential network wait.
  const postStarted = performance.now();
  const [charactersUsed] = await Promise.all([
    addUsage(context.id, chars),
    sql`
      UPDATE devices
      SET last_seen_at = now()
      WHERE license_id = ${context.id}::uuid
        AND device_hash = ${deviceHash}
        AND last_seen_at < now() - interval '5 minutes'
    `,
  ]);
  const postMs = performance.now() - postStarted;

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
      rateMs: Math.round(rateMs),
      contextMs: Math.round(contextMs),
      providerMs: Math.round(providerMs),
      postMs: Math.round(postMs),
      totalMs: Math.round(totalMs),
    },
  });
  response.headers.set(
    "Server-Timing",
    `rate;dur=${rateMs.toFixed(1)}, context;dur=${contextMs.toFixed(1)}, provider;dur=${providerMs.toFixed(1)}, post;dur=${postMs.toFixed(1)}, total;dur=${totalMs.toFixed(1)}`,
  );
  return response;
}
