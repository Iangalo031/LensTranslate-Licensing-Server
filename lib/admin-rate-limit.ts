import crypto from "node:crypto";
import { sql } from "./db";

function hashIp(ip: string): string {
  const secret = process.env.ADMIN_SESSION_SECRET ?? "";
  return crypto.createHmac("sha256", secret).update(ip || "unknown").digest("hex");
}

export async function adminLoginAllowed(ip: string, maxAttempts = 8): Promise<boolean> {
  const now = new Date();
  const bucket = new Date(Math.floor(now.getTime() / (15 * 60_000)) * 15 * 60_000);
  const ipHash = hashIp(ip);
  const rows = await sql`
    INSERT INTO admin_login_rate_limits (ip_hash, bucket_start, attempt_count, updated_at)
    VALUES (${ipHash}, ${bucket.toISOString()}::timestamptz, 1, now())
    ON CONFLICT (ip_hash, bucket_start)
    DO UPDATE SET attempt_count = admin_login_rate_limits.attempt_count + 1, updated_at=now()
    RETURNING attempt_count
  `;
  return Number(rows[0]?.attempt_count ?? 1) <= maxAttempts;
}

export async function clearAdminLoginBucket(ip: string): Promise<void> {
  const now = new Date();
  const bucket = new Date(Math.floor(now.getTime() / (15 * 60_000)) * 15 * 60_000);
  const ipHash = hashIp(ip);
  await sql`DELETE FROM admin_login_rate_limits WHERE ip_hash=${ipHash} AND bucket_start=${bucket.toISOString()}::timestamptz`;
}
