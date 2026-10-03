import { NextRequest, NextResponse } from "next/server";
import { sql } from "../../../../lib/db";
import { hashDeviceId } from "../../../../lib/crypto";
import { bearerToken, jsonError, readJson } from "../../../../lib/http";
import { getLicenseById, licenseStatusPayload } from "../../../../lib/license";
import { verifyDeviceToken } from "../../../../lib/tokens";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const token = verifyDeviceToken(bearerToken(request));
  if (!token) return jsonError("This device session is no longer valid.", 401);

  let body: Record<string, unknown>;
  try {
    body = await readJson(request);
  } catch {
    return jsonError("Invalid request body.", 400);
  }
  const deviceId = String(body.deviceId ?? "").trim();
  if (!deviceId) return jsonError("Device ID is required.", 400);
  const deviceHash = hashDeviceId(deviceId);
  if (deviceHash !== token.deviceHash) return jsonError("This session belongs to a different device.", 403);

  await sql`
    UPDATE devices
    SET revoked_at = now(), last_seen_at = now()
    WHERE license_id = ${token.licenseId}::uuid AND device_hash = ${deviceHash}
  `;
  const license = await getLicenseById(token.licenseId);
  if (!license) return jsonError("License not found.", 404);
  return NextResponse.json({ license: await licenseStatusPayload(license) });
}
