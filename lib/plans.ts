export type PlanCode = "pro_monthly" | "power_monthly" | "pro_annual" | "power_annual" | "trial";

export const DEFAULT_PLANS: Record<PlanCode, { name: string; characterLimit: number; deviceLimit: number }> = {
  pro_monthly: { name: "Pro", characterLimit: 250_000, deviceLimit: 2 },
  power_monthly: { name: "Power", characterLimit: 1_000_000, deviceLimit: 2 },
  pro_annual: { name: "Annual Pro", characterLimit: 250_000, deviceLimit: 2 },
  power_annual: { name: "Annual Power", characterLimit: 1_000_000, deviceLimit: 2 },
  trial: { name: "Trial", characterLimit: 25_000, deviceLimit: 1 },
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
