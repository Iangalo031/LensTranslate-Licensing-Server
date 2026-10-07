import { NextRequest, NextResponse } from "next/server";
import { sql } from "../../../../lib/db";
import { hashDeviceId, hashLicenseKey } from "../../../../lib/crypto";
import { effectiveEntitlement, licenseStatusPayload, LicenseRow } from "../../../../lib/license";
import { issueDeviceToken } from "../../../../lib/tokens";
import { jsonError, readJson } from "../../../../lib/http";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await readJson(request);
  } catch {
    return jsonError("Invalid request body.", 400);
  }

  const licenseKey = String(body.licenseKey ?? "").trim();
  const email = String(body.email ?? "").trim().toLowerCase();
  const deviceId = String(body.deviceId ?? "").trim();
  const deviceName = String(body.deviceName ?? "").trim().slice(0, 160);
  const appName = String(body.app ?? "LensTranslate Windows").trim().slice(0, 160);

  if (!licenseKey || !deviceId) return jsonError("License key and device ID are required.", 400);

  const licenseHash = hashLicenseKey(licenseKey);
  const rows = await sql`
    SELECT l.*, c.email, c.display_name
    FROM licenses l
    JOIN customers c ON c.id = l.customer_id
    WHERE l.license_key_hash = ${licenseHash}
    LIMIT 1
  `;
  const license = rows[0] as unknown as LicenseRow | undefined;
  if (!license) return jsonError("This LensTranslate license is not valid.", 401);

  if (email && license.email.toLowerCase() !== email) {
    return jsonError("The email does not match this LensTranslate license.", 403);
  }

  const entitlement = effectiveEntitlement(license);
  if (!entitlement.active) return jsonError(entitlement.message, 403);

  const deviceHash = hashDeviceId(deviceId);
  if (license.plan_code === "trial") {
    const activation = await sql`
      SELECT lt_activate_trial_device(
        ${license.id}::uuid,
        ${deviceHash},
        ${deviceName},
        ${appName},
        ${entitlement.deviceLimit}
      ) AS result
    `;
    const result = String(activation[0]?.result ?? "");
    if (result === "trial_already_used") {
      return jsonError("This Windows device has already used a LensTranslate free trial. Upgrade to continue translating live.", 403);
    }
    if (result !== "activated") {
      return jsonError(`This free trial is already active on ${entitlement.deviceLimit} device.`, 403);
    }
  } else {
    const activation = await sql`
      SELECT lt_activate_device(
        ${license.id}::uuid,
        ${deviceHash},
        ${deviceName},
        ${appName},
        ${entitlement.deviceLimit}
      ) AS activated
    `;
    if (!Boolean(activation[0]?.activated)) {
      return jsonError(`This license is already active on ${entitlement.deviceLimit} devices. Revoke an old device first.`, 403);
    }
  }

  const token = issueDeviceToken(license.id, deviceHash);
  const status = await licenseStatusPayload(license);
  return NextResponse.json({ deviceToken: token, license: status });
}
