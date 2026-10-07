import { NextRequest, NextResponse } from "next/server";
import { audit } from "../../../../lib/admin";
import { encryptLicenseKey, generateLicenseKey, hashLicenseKey } from "../../../../lib/crypto";
import { sql } from "../../../../lib/db";
import { sendLicenseEmail } from "../../../../lib/email";
import { jsonError, readJson } from "../../../../lib/http";
import { hashTrialVerificationToken, STANDARD_FREE_TRIAL_CHARACTER_LIMIT } from "../../../../lib/trial";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await readJson(request);
  } catch {
    return jsonError("Invalid request body.", 400);
  }

  const token = String(body.token ?? "").trim();
  if (token.length < 24) return jsonError("This verification link is not valid.", 400);

  const key = generateLicenseKey();
  const keyHash = hashLicenseKey(key);
  const keyCiphertext = encryptLicenseKey(key);
  const last4 = key.replace(/-/g, "").slice(-4);
  const tokenHash = hashTrialVerificationToken(token);

  // This single statement consumes the emailed token, creates exactly one
  // claim for the hashed address, verifies the customer email, and creates a
  // normal 10k / 7-day trial license. The public request body has no field
  // that can increase the allowance to 30k.
  const rows = await sql`
    WITH verification AS (
      UPDATE trial_verifications
      SET consumed_at = now()
      WHERE token_hash = ${tokenHash}
        AND consumed_at IS NULL
        AND expires_at > now()
      RETURNING email, email_hash, display_name
    ),
    eligible AS (
      SELECT v.*
      FROM verification v
      WHERE NOT EXISTS (
        SELECT 1
        FROM customers c
        JOIN licenses l ON l.customer_id = c.id
        WHERE lower(c.email) = lower(v.email)
      )
    ),
    claim AS (
      INSERT INTO trial_email_claims (email_hash)
      SELECT email_hash
      FROM eligible
      ON CONFLICT (email_hash) DO NOTHING
      RETURNING email_hash
    ),
    customer AS (
      INSERT INTO customers (email, display_name, email_verified_at, updated_at)
      SELECT e.email, e.display_name, now(), now()
      FROM eligible e
      JOIN claim c ON c.email_hash = e.email_hash
      ON CONFLICT (email)
      DO UPDATE SET
        display_name = COALESCE(EXCLUDED.display_name, customers.display_name),
        email_verified_at = COALESCE(customers.email_verified_at, now()),
        updated_at = now()
      RETURNING id, email
    ),
    created_license AS (
      INSERT INTO licenses (
        customer_id, license_key_hash, license_key_last4, license_key_ciphertext,
        plan_code, billing_status, character_limit_override, device_limit_override
      )
      SELECT
        c.id, ${keyHash}, ${last4}, ${keyCiphertext},
        'trial', 'on_trial', NULL, 1
      FROM customer c
      RETURNING id, customer_id
    )
    SELECT cl.id, c.email
    FROM created_license cl
    JOIN customer c ON c.id = cl.customer_id
    LIMIT 1
  `;

  if (!rows.length) {
    return jsonError("This trial link is no longer valid, expired, or this account already has LensTranslate access.", 409);
  }

  const licenseId = String(rows[0].id);
  const email = String(rows[0].email);
  const emailed = await sendLicenseEmail({ to: email, licenseKey: key, planName: "Free Trial" });
  await audit(licenseId, "verified_trial_created", {
    characterLimit: STANDARD_FREE_TRIAL_CHARACTER_LIMIT,
    durationDays: 7,
    licenseEmailSent: emailed,
  });

  return NextResponse.json({
    ok: true,
    licenseKey: key,
    licenseEmailSent: emailed,
    trial: {
      characterLimit: STANDARD_FREE_TRIAL_CHARACTER_LIMIT,
      durationDays: 7,
      deviceLimit: 1,
    },
  });
}
