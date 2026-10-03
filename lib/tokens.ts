import crypto from "node:crypto";

type DeviceTokenPayload = {
  licenseId: string;
  deviceHash: string;
  iat: number;
  exp: number;
};

function secret(): string {
  const value = process.env.DEVICE_TOKEN_SECRET;
  if (!value) throw new Error("DEVICE_TOKEN_SECRET is required");
  return value;
}

function b64url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

function sign(body: string): string {
  return crypto.createHmac("sha256", secret()).update(body).digest("base64url");
}

export function issueDeviceToken(licenseId: string, deviceHash: string, ttlSeconds = 60 * 60 * 24 * 7): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: DeviceTokenPayload = { licenseId, deviceHash, iat: now, exp: now + ttlSeconds };
  const body = b64url(JSON.stringify(payload));
  return `${body}.${sign(body)}`;
}

export function verifyDeviceToken(token: string): DeviceTokenPayload | null {
  const [body, signature] = token.split(".");
  if (!body || !signature) return null;
  const expected = sign(body);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as DeviceTokenPayload;
    if (!payload.licenseId || !payload.deviceHash || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}
