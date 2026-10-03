import crypto from "node:crypto";

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function hmacHex(secret: string, value: string): string {
  return crypto.createHmac("sha256", secret).update(value).digest("hex");
}

export function safeEqualText(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function generateLicenseKey(): string {
  const raw = crypto.randomBytes(15).toString("base64url").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20);
  return `LT-${raw.match(/.{1,5}/g)?.join("-") ?? raw}`;
}

export function hashLicenseKey(key: string): string {
  const pepper = process.env.LICENSE_HASH_PEPPER;
  if (!pepper) throw new Error("LICENSE_HASH_PEPPER is required");
  return sha256Hex(`${pepper}:${key.trim().toUpperCase()}`);
}

export function hashDeviceId(deviceId: string): string {
  const pepper = process.env.DEVICE_HASH_PEPPER;
  if (!pepper) throw new Error("DEVICE_HASH_PEPPER is required");
  return sha256Hex(`${pepper}:${deviceId.trim()}`);
}

function encryptionKey(): Buffer {
  const raw = process.env.LICENSE_ENCRYPTION_KEY ?? "";
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("LICENSE_ENCRYPTION_KEY must be exactly 32 bytes encoded as base64");
  return key;
}

export function encryptLicenseKey(value: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptLicenseKey(value: string): string {
  const [ivPart, tagPart, dataPart] = value.split(".");
  if (!ivPart || !tagPart || !dataPart) throw new Error("Invalid encrypted license key");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivPart, "base64url"));
  decipher.setAuthTag(Buffer.from(tagPart, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(dataPart, "base64url")), decipher.final()]).toString("utf8");
}
