import { NextRequest, NextResponse } from "next/server";
import { sql } from "../../../lib/db";
import { hashDeviceId } from "../../../lib/crypto";
import { bearerToken, jsonError, readJson } from "../../../lib/http";
import { addUsage, effectiveEntitlement, getCurrentUsage, getLicenseById, licenseStatusPayload } from "../../../lib/license";
import { translateWithLingvanex } from "../../../lib/lingvanex";
import { enforceDeviceRateLimit } from "../../../lib/rate-limit";
import { verifyDeviceToken } from "../../../lib/tokens";

export const runtime = "nodejs";

const MAX_TEXTS = 100;
const MAX_CHARS = 100_000;

export async function POST(request: NextRequest) {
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

  const rateAllowed = await enforceDeviceRateLimit(deviceHash);
  if (!rateAllowed) return jsonError("Too many translation requests. Please slow down briefly.", 429);

  const deviceRows = await sql`
    SELECT id FROM devices
    WHERE license_id = ${token.licenseId}::uuid AND device_hash = ${deviceHash} AND revoked_at IS NULL
    LIMIT 1
  `;
  if (!deviceRows.length) return jsonError("This device is no longer active for this license.", 403);

  const license = await getLicenseById(token.licenseId);
  if (!license) return jsonError("License not found.", 401);
  const entitlement = effectiveEntitlement(license);
  if (!entitlement.active) return jsonError(entitlement.message, 403);

  const currentUsage = await getCurrentUsage(license.id);
  if (entitlement.characterLimit > 0 && currentUsage + chars > entitlement.characterLimit) {
    return jsonError("Your monthly LensTranslate character allowance has been reached.", 403);
  }

  let translations: string[];
  try {
    translations = await translateWithLingvanex({ texts, sourceLanguage, targetLanguage });
  } catch (error) {
    console.error("Lingvanex provider failure", error instanceof Error ? error.message : "unknown");
    return jsonError("Translation service is temporarily unavailable. Please try again.", 502);
  }

  if (translations.length !== texts.length) {
    return jsonError("Translation service returned an incomplete response. Please try again.", 502);
  }

  await addUsage(license.id, chars);
  await sql`
    UPDATE devices SET last_seen_at = now()
    WHERE license_id = ${license.id}::uuid AND device_hash = ${deviceHash}
  `;

  return NextResponse.json({ translations, license: await licenseStatusPayload(license) });
}
