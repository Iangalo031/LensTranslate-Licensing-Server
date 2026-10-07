import { NextRequest, NextResponse } from "next/server";
import { isAdmin } from "../../../../lib/admin-auth";
import { sql } from "../../../../lib/db";
import { encryptLicenseKey, generateLicenseKey, hashLicenseKey } from "../../../../lib/crypto";
import { audit } from "../../../../lib/admin";
import { planDefaults } from "../../../../lib/license";
import { isPlanCode } from "../../../../lib/plans";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  if (!(await isAdmin())) return NextResponse.redirect(new URL("/admin/login", request.url), 303);
  const form = await request.formData();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const displayName = String(form.get("displayName") ?? "").trim();
  const rawPlanCode = String(form.get("planCode") ?? "power_monthly").trim();
  const access = String(form.get("access") ?? "30days").trim();
  const verifiedTrial = String(form.get("trialAllowance") ?? "10000").trim() === "30000";
  if (!email.includes("@")) return NextResponse.redirect(new URL("/admin?error=email", request.url), 303);
  if (!isPlanCode(rawPlanCode)) return NextResponse.redirect(new URL("/admin?error=plan", request.url), 303);
  const planCode = rawPlanCode;
  const isTrial = planCode === "trial";

  const customerRows = await sql`
    INSERT INTO customers (email, display_name, email_verified_at, updated_at)
    VALUES (${email}, ${displayName || null}, CASE WHEN ${isTrial} THEN now() ELSE NULL END, now())
    ON CONFLICT (email)
    DO UPDATE SET
      display_name = COALESCE(EXCLUDED.display_name, customers.display_name),
      email_verified_at = CASE WHEN ${isTrial} THEN COALESCE(customers.email_verified_at, now()) ELSE customers.email_verified_at END,
      updated_at = now()
    RETURNING id
  `;
  const customerId = String(customerRows[0].id);
  if (isTrial) {
    const existingTrial = await sql`
      SELECT id FROM licenses
      WHERE customer_id = ${customerId}::uuid
        AND plan_code = 'trial'
      LIMIT 1
    `;
    if (existingTrial.length) return NextResponse.redirect(new URL("/admin?error=trial_exists", request.url), 303);
  }
  const key = generateLicenseKey();
  const keyHash = hashLicenseKey(key);
  const keyCiphertext = encryptLicenseKey(key);
  const last4 = key.replace(/-/g, "").slice(-4);
  const lifetime = !isTrial && access === "lifetime";
  const manualUntil = !isTrial && access === "30days" ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() : null;
  const billingStatus = isTrial ? "on_trial" : access === "paid" ? "active" : "inactive";
  const characterLimitOverride = isTrial && verifiedTrial ? 30_000 : null;
  const notes = isTrial && verifiedTrial ? "Verified early-access / reviewer / referral free trial: 30,000 characters." : null;

  const rows = await sql`
    INSERT INTO licenses (
      customer_id, license_key_hash, license_key_last4, license_key_ciphertext, plan_code, billing_status,
      lifetime_access, manual_access_until, manual_access_reason, character_limit_override, device_limit_override, internal_notes
    ) VALUES (
      ${customerId}::uuid, ${keyHash}, ${last4}, ${keyCiphertext}, ${planCode}, ${billingStatus},
      ${lifetime}, ${manualUntil}, ${isTrial ? "Free trial: 7 days" : lifetime ? "Admin lifetime complimentary access" : access === "30days" ? "Admin 30-day complimentary access" : null},
      ${characterLimitOverride}, ${isTrial ? 1 : null}, ${notes}
    ) RETURNING id
  `;
  const licenseId = String(rows[0].id);
  await audit(licenseId, "license_created", { email, planCode, access: isTrial ? "7day_trial" : access, characterLimitOverride });
  const plan = planDefaults(planCode);

  const url = new URL(`/admin/licenses/${licenseId}`, request.url);
  url.searchParams.set("newKey", key);
  url.searchParams.set("created", plan.name);
  return NextResponse.redirect(url, 303);
}
