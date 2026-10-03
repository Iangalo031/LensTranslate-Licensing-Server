import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { sql } from "../../../../lib/db";
import { encryptLicenseKey, generateLicenseKey, hashLicenseKey, sha256Hex } from "../../../../lib/crypto";
import { variantToPlan } from "../../../../lib/plans";
import { planDefaults } from "../../../../lib/license";
import { sendLicenseEmail } from "../../../../lib/email";

export const runtime = "nodejs";

function verifySignature(raw: string, signature: string): boolean {
  const secret = process.env.LEMONSQUEEZY_WEBHOOK_SECRET ?? "";
  if (!secret || !signature) return false;
  const digest = crypto.createHmac("sha256", secret).update(raw).digest("hex");
  const a = Buffer.from(digest, "utf8");
  const b = Buffer.from(signature, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function accessUntilFrom(attributes: Record<string, unknown>, status: string): string | null {
  if (!["cancelled", "canceled", "paused"].includes(status)) return null;
  const candidate = attributes.ends_at ?? attributes.renews_at;
  if (!candidate) return null;
  const d = new Date(String(candidate));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export async function POST(request: NextRequest) {
  const raw = await request.text();
  const signature = request.headers.get("x-signature") ?? "";
  if (!verifySignature(raw, signature)) return NextResponse.json({ error: "Invalid webhook signature" }, { status: 401 });

  let payload: any;
  try { payload = JSON.parse(raw); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const eventName = String(payload?.meta?.event_name ?? request.headers.get("x-event-name") ?? "unknown");
  const data = payload?.data ?? {};
  const attributes = (data?.attributes ?? {}) as Record<string, unknown>;
  const externalEventId = sha256Hex(`${eventName}:${raw}`);

  const inserted = await sql`
    INSERT INTO webhook_events (provider, external_event_id, event_name, payload)
    VALUES ('lemonsqueezy', ${externalEventId}, ${eventName}, ${raw}::jsonb)
    ON CONFLICT (provider, external_event_id) DO NOTHING
    RETURNING id
  `;
  if (!inserted.length) return NextResponse.json({ ok: true, duplicate: true });

  if (!eventName.startsWith("subscription_")) return NextResponse.json({ ok: true, ignored: true });

  const subscriptionId = String(data?.id ?? "");
  const customerId = String(attributes.customer_id ?? "");
  const variantId = String(attributes.variant_id ?? "");
  const status = String(attributes.status ?? "inactive").toLowerCase();
  const planCode = variantToPlan(variantId) ?? "power_monthly";
  const email = String(attributes.user_email ?? payload?.meta?.custom_data?.email ?? "").trim().toLowerCase();
  const name = String(attributes.user_name ?? payload?.meta?.custom_data?.name ?? "").trim();
  const billingUntil = accessUntilFrom(attributes, status);

  const existing = await sql`SELECT id, customer_id FROM licenses WHERE lemon_subscription_id=${subscriptionId} LIMIT 1`;
  if (existing.length) {
    await sql`
      UPDATE licenses
      SET plan_code=${planCode}, billing_status=${status}, billing_access_until=${billingUntil},
          lemon_customer_id=${customerId || null}, lemon_variant_id=${variantId || null}, updated_at=now()
      WHERE id=${String(existing[0].id)}::uuid
    `;
    if (email) {
      await sql`UPDATE customers SET email=${email}, display_name=COALESCE(${name || null}, display_name), updated_at=now() WHERE id=${String(existing[0].customer_id)}::uuid`;
    }
    return NextResponse.json({ ok: true, updated: true });
  }

  if (!email || !subscriptionId) return NextResponse.json({ ok: true, deferred: true });

  const customerRows = await sql`
    INSERT INTO customers (email, display_name, updated_at)
    VALUES (${email}, ${name || null}, now())
    ON CONFLICT (email) DO UPDATE SET display_name=COALESCE(EXCLUDED.display_name, customers.display_name), updated_at=now()
    RETURNING id
  `;
  const localCustomerId = String(customerRows[0].id);
  const key = generateLicenseKey();
  const keyHash = hashLicenseKey(key);
  const encryptedKey = encryptLicenseKey(key);
  const last4 = key.replace(/-/g, "").slice(-4);

  const created = await sql`
    INSERT INTO licenses (
      customer_id, license_key_hash, license_key_last4, license_key_ciphertext,
      plan_code, billing_status, billing_access_until, lemon_subscription_id, lemon_customer_id, lemon_variant_id
    ) VALUES (
      ${localCustomerId}::uuid, ${keyHash}, ${last4}, ${encryptedKey},
      ${planCode}, ${status}, ${billingUntil}, ${subscriptionId}, ${customerId || null}, ${variantId || null}
    ) RETURNING id
  `;
  const licenseId = String(created[0].id);
  const plan = planDefaults(planCode);
  const emailed = await sendLicenseEmail({ to: email, licenseKey: key, planName: plan.name });
  await sql`
    INSERT INTO admin_audit_log (license_id, action, details)
    VALUES (${licenseId}::uuid, 'subscription_license_created', ${JSON.stringify({ eventName, emailed, planCode })}::jsonb)
  `;
  return NextResponse.json({ ok: true, created: true, emailed });
}
