import crypto from "node:crypto";
import { cookies } from "next/headers";

const COOKIE = "lt_admin";

function sessionSecret(): string {
  const value = process.env.ADMIN_SESSION_SECRET;
  if (!value) throw new Error("ADMIN_SESSION_SECRET is required");
  return value;
}

function sign(value: string): string {
  return crypto.createHmac("sha256", sessionSecret()).update(value).digest("base64url");
}

export function verifyAdminPassword(password: string): boolean {
  const encoded = process.env.ADMIN_PASSWORD_HASH ?? "";
  const [kind, saltHex, hashHex] = encoded.split("$");
  if (kind !== "scrypt" || !saltHex || !hashHex) return false;
  try {
    const actual = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), 64);
    const expected = Buffer.from(hashHex, "hex");
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export async function createAdminSession(): Promise<void> {
  const email = (process.env.ADMIN_EMAIL ?? "owner").toLowerCase();
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 12;
  const body = Buffer.from(JSON.stringify({ email, exp })).toString("base64url");
  const value = `${body}.${sign(body)}`;
  const jar = await cookies();
  jar.set(COOKIE, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: 60 * 60 * 12,
  });
}

export async function clearAdminSession(): Promise<void> {
  const jar = await cookies();
  jar.set(COOKIE, "", { httpOnly: true, sameSite: "strict", path: "/", maxAge: 0 });
}

export async function isAdmin(): Promise<boolean> {
  const jar = await cookies();
  const raw = jar.get(COOKIE)?.value ?? "";
  const [body, sig] = raw.split(".");
  if (!body || !sig) return false;
  const expected = sign(body);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { email: string; exp: number };
    return data.email === (process.env.ADMIN_EMAIL ?? "owner").toLowerCase() && data.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}
