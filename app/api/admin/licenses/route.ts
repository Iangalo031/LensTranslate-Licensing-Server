import { NextRequest, NextResponse } from "next/server";
import { isAdmin } from "../../../../lib/admin-auth";
import { sql } from "../../../../lib/db";
import { encryptLicenseKey, generateLicenseKey, hashLicenseKey } from "../../../../lib/crypto";
import { audit } from "../../../../lib/admin";
import { planDefaults } from "../../../../lib/license";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  if (!(await isAdmin())) return NextResponse.redirect(new URL("/admin/login", request.url), 303);
  const form = await request.formData();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const displayName = String(form.get("displayName") ?? "").trim();
  const planCode = String(form.get("planCode") ?? "power_monthly").trim();
  const access = String(form.get("access") ?? "30days").trim();
  if (!email.includes("@")) return NextResponse.redirect(new URL("/admin?error=email", request.url), 303);

  const customerRows = await sql`
    INSERT INTO customers (email, display_name, updated_at)
    VALUES (${email}, ${displayName || null}, now())
    ON CONFLICT (email)
    DO UPDATE SET display_name = COALESCE(EXCLUDED.display_name, customers.display_name), updated_at = now()
    RETURNING id
  `;
  const customerId = String(customerRows[0].id);
  const key = generateLicenseKey();
  const keyHash = hashLicenseKey(key);
  const keyCiphertext = encryptLicenseKey(key);
  const last4 = key.replace(/-/g, "").slice(-4);
  const lifetime = access === "lifetime";
  const manualUntil = access === "30days" ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() : null;
  const billingStatus = access === "paid" ? "active" : "inactive";

  const rows = await sql`
    INSERT INTO licenses (
      customer_id, license_key_hash, license_key_last4, license_key_ciphertext, plan_code, billing_status,
      lifetime_access, manual_access_until, manual_access_reason
    ) VALUES (
      ${customerId}::uuid, ${keyHash}, ${last4}, ${keyCiphertext}, ${planCode}, ${billingStatus},
      ${lifetime}, ${manualUntil}, ${lifetime ? "Admin lifetime complimentary access" : access === "30days" ? "Admin 30-day complimentary access" : null}
    ) RETURNING id
  `;
  const licenseId = String(rows[0].id);
  await audit(licenseId, "license_created", { email, planCode, access });
  const plan = planDefaults(planCode);

  const url = new URL(`/admin/licenses/${licenseId}`, request.url);
  url.searchParams.set("newKey", key);
  url.searchParams.set("created", plan.name);
  return NextResponse.redirect(url, 303);
}
