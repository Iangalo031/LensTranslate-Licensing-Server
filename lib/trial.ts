import { sha256Hex } from "./crypto";

export const STANDARD_FREE_TRIAL_CHARACTER_LIMIT = 10_000;
export const VERIFIED_FREE_TRIAL_CHARACTER_LIMIT = 30_000;
export const FREE_TRIAL_DURATION_DAYS = 7;
export const DEFAULT_MONTHLY_TRIAL_POOL_CHARACTER_LIMIT = 4_000_000;

export function isTrialPlan(planCode: string | null | undefined): boolean {
  return String(planCode ?? "").toLowerCase() === "trial";
}

/**
 * Only the two published trial allowances are valid. A non-standard or old
 * override deliberately falls back to the normal 10k allowance rather than
 * accidentally preserving a larger pre-launch trial.
 */
export function effectiveTrialCharacterLimit(value: number | string | null | undefined): number {
  const parsed = Number(value ?? 0);
  return parsed === VERIFIED_FREE_TRIAL_CHARACTER_LIMIT
    ? VERIFIED_FREE_TRIAL_CHARACTER_LIMIT
    : STANDARD_FREE_TRIAL_CHARACTER_LIMIT;
}

function trialPepper(): string {
  // LICENSE_HASH_PEPPER is already mandatory in every production deployment.
  // TRIAL_TOKEN_PEPPER may be set separately to rotate trial links without
  // affecting license-key hashes.
  const value = (process.env.TRIAL_TOKEN_PEPPER ?? process.env.LICENSE_HASH_PEPPER ?? "").trim();
  if (!value) throw new Error("TRIAL_TOKEN_PEPPER or LICENSE_HASH_PEPPER is required");
  return value;
}

export function hashTrialVerificationToken(token: string): string {
  return sha256Hex(`${trialPepper()}:verification:${token}`);
}

export function hashTrialEmail(email: string): string {
  return sha256Hex(`${trialPepper()}:email:${normalizeTrialEmail(email)}`);
}

export function normalizeTrialEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isPlausibleEmail(email: string): boolean {
  // This is intentionally modest validation. Ownership is proven by the
  // emailed link, not by a fragile regular expression.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}
