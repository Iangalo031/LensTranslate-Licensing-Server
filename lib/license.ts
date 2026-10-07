import { sql } from "./db";
import { DEFAULT_PLANS, PlanCode } from "./plans";
import { effectiveTrialCharacterLimit, isTrialPlan } from "./trial";

export type LicenseRow = {
  id: string;
  customer_id: string;
  email: string;
  display_name: string | null;
  plan_code: string;
  billing_status: string;
  billing_access_until: string | null;
  blocked: boolean;
  lifetime_access: boolean;
  manual_access_until: string | null;
  manual_access_reason: string | null;
  trial_expires_at: string | null;
  device_limit_override: number | null;
  character_limit_override: number | null;
  license_key_last4: string;
  license_key_ciphertext: string | null;
  lemon_subscription_id: string | null;
  lemon_customer_id: string | null;
  created_at: string;
  updated_at: string;
};

export type EffectiveEntitlement = {
  active: boolean;
  plan: string;
  planCode: string;
  characterLimit: number;
  deviceLimit: number;
  accessSource: "blocked" | "trial" | "lifetime" | "manual" | "billing" | "inactive";
  message: string;
};

export function planDefaults(planCode: string): { name: string; characterLimit: number; deviceLimit: number } {
  return DEFAULT_PLANS[(planCode as PlanCode)] ?? { name: planCode || "Licensed", characterLimit: 0, deviceLimit: 2 };
}

export function effectiveEntitlement(license: LicenseRow, now = new Date()): EffectiveEntitlement {
  const defaults = planDefaults(license.plan_code);
  const characterLimit = isTrialPlan(license.plan_code)
    ? effectiveTrialCharacterLimit(license.character_limit_override)
    : Number(license.character_limit_override ?? defaults.characterLimit);
  const deviceLimit = Number(license.device_limit_override ?? defaults.deviceLimit);

  if (license.blocked) {
    return { active: false, plan: defaults.name, planCode: license.plan_code, characterLimit, deviceLimit, accessSource: "blocked", message: "This license is suspended." };
  }
  if (isTrialPlan(license.plan_code)) {
    const expiry = license.trial_expires_at ? new Date(license.trial_expires_at) : null;
    if (!expiry || Number.isNaN(expiry.getTime()) || expiry.getTime() <= now.getTime()) {
      return { active: false, plan: defaults.name, planCode: license.plan_code, characterLimit, deviceLimit, accessSource: "trial", message: "Your 7-day free trial has ended. Upgrade to continue translating live." };
    }
    if (!["active", "on_trial", "trialing", "past_due_grace"].includes((license.billing_status || "").toLowerCase())) {
      return { active: false, plan: defaults.name, planCode: license.plan_code, characterLimit, deviceLimit, accessSource: "inactive", message: "This free trial is not active." };
    }
    return { active: true, plan: defaults.name, planCode: license.plan_code, characterLimit, deviceLimit, accessSource: "trial", message: `Free trial ends ${expiry.toISOString()}` };
  }
  if (license.lifetime_access) {
    return { active: true, plan: defaults.name, planCode: license.plan_code, characterLimit, deviceLimit, accessSource: "lifetime", message: "Lifetime access" };
  }
  if (license.manual_access_until && new Date(license.manual_access_until).getTime() > now.getTime()) {
    return { active: true, plan: defaults.name, planCode: license.plan_code, characterLimit, deviceLimit, accessSource: "manual", message: `Complimentary access until ${license.manual_access_until}` };
  }
  if (license.billing_access_until && new Date(license.billing_access_until).getTime() > now.getTime()) {
    return { active: true, plan: defaults.name, planCode: license.plan_code, characterLimit, deviceLimit, accessSource: "billing", message: `Paid access until ${license.billing_access_until}` };
  }
  if (["active", "on_trial", "trialing", "past_due_grace"].includes((license.billing_status || "").toLowerCase())) {
    return { active: true, plan: defaults.name, planCode: license.plan_code, characterLimit, deviceLimit, accessSource: "billing", message: "Subscription active" };
  }
  return { active: false, plan: defaults.name, planCode: license.plan_code, characterLimit, deviceLimit, accessSource: "inactive", message: "This subscription is not active." };
}

export function currentPeriodMonth(date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export async function getCurrentUsage(licenseId: string): Promise<number> {
  const month = currentPeriodMonth();
  const rows = await sql`
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM licenses WHERE id = ${licenseId}::uuid AND plan_code = 'trial')
        THEN COALESCE((SELECT characters_used FROM trial_usage WHERE license_id = ${licenseId}::uuid), 0)
      ELSE COALESCE((SELECT characters_used FROM usage_months WHERE license_id = ${licenseId}::uuid AND period_month = ${month}), 0)
    END::bigint AS characters_used
  `;
  return Number(rows[0]?.characters_used ?? 0);
}

export async function addUsage(licenseId: string, characters: number): Promise<number> {
  const month = currentPeriodMonth();
  const rows = await sql`
    INSERT INTO usage_months (license_id, period_month, characters_used, updated_at)
    VALUES (${licenseId}::uuid, ${month}, ${characters}, now())
    ON CONFLICT (license_id, period_month)
    DO UPDATE SET characters_used = usage_months.characters_used + EXCLUDED.characters_used, updated_at = now()
    RETURNING characters_used
  `;
  return Number(rows[0]?.characters_used ?? characters);
}

export async function countActiveDevices(licenseId: string): Promise<number> {
  const rows = await sql`SELECT count(*)::int AS count FROM devices WHERE license_id = ${licenseId}::uuid AND revoked_at IS NULL`;
  return Number(rows[0]?.count ?? 0);
}

export async function licenseStatusPayload(license: LicenseRow) {
  const entitlement = effectiveEntitlement(license);
  const [charactersUsed, devicesActive] = await Promise.all([
    getCurrentUsage(license.id),
    countActiveDevices(license.id),
  ]);
  return {
    active: entitlement.active,
    status: entitlement.active ? "active" : "inactive",
    plan: entitlement.plan,
    characterLimit: entitlement.characterLimit,
    charactersUsed,
    deviceLimit: entitlement.deviceLimit,
    devicesActive,
    checkedAt: new Date().toISOString(),
    message: entitlement.message,
  };
}

export async function getLicenseById(id: string): Promise<LicenseRow | null> {
  const rows = await sql`
    SELECT l.*, c.email, c.display_name
    FROM licenses l
    JOIN customers c ON c.id = l.customer_id
    WHERE l.id = ${id}::uuid
    LIMIT 1
  `;
  return (rows[0] as unknown as LicenseRow) ?? null;
}
