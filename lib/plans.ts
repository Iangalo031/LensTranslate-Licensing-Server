export type PlanCode = "pro_monthly" | "power_monthly" | "pro_annual" | "power_annual" | "trial";

export function isPlanCode(value: string): value is PlanCode {
  return ["pro_monthly", "power_monthly", "pro_annual", "power_annual", "trial"].includes(value);
}

export const DEFAULT_PLANS: Record<PlanCode, { name: string; characterLimit: number; deviceLimit: number }> = {
  // Kept only for existing subscribers. Do not attach a new public checkout
  // to these legacy 250k variants.
  pro_monthly: { name: "Legacy Pro", characterLimit: 250_000, deviceLimit: 2 },
  power_monthly: { name: "Pro", characterLimit: 1_000_000, deviceLimit: 2 },
  pro_annual: { name: "Legacy Annual Pro", characterLimit: 250_000, deviceLimit: 2 },
  power_annual: { name: "Pro Annual", characterLimit: 1_000_000, deviceLimit: 2 },
  trial: { name: "Free Trial", characterLimit: 10_000, deviceLimit: 1 },
};

export function variantToPlan(variantId: string): PlanCode | null {
  const map: Array<[string | undefined, PlanCode]> = [
    [process.env.LEMONSQUEEZY_VARIANT_PRO_MONTHLY, "pro_monthly"],
    [process.env.LEMONSQUEEZY_VARIANT_POWER_MONTHLY, "power_monthly"],
    [process.env.LEMONSQUEEZY_VARIANT_PRO_ANNUAL, "pro_annual"],
    [process.env.LEMONSQUEEZY_VARIANT_POWER_ANNUAL, "power_annual"],
  ];
  return map.find(([id]) => id && id === variantId)?.[1] ?? null;
}
