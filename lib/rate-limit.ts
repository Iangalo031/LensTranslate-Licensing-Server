import { sql } from "./db";

export async function enforceDeviceRateLimit(deviceHash: string, maxPerMinute = 90): Promise<boolean> {
  const bucket = new Date();
  bucket.setUTCSeconds(0, 0);
  const rows = await sql`
    INSERT INTO request_rate_limits (device_hash, bucket_minute, request_count, updated_at)
    VALUES (${deviceHash}, ${bucket.toISOString()}::timestamptz, 1, now())
    ON CONFLICT (device_hash, bucket_minute)
    DO UPDATE SET request_count = request_rate_limits.request_count + 1, updated_at = now()
    RETURNING request_count
  `;
  return Number(rows[0]?.request_count ?? 1) <= maxPerMinute;
}
