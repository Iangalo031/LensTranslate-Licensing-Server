import { sql } from "./db";

export async function audit(licenseId: string | null, action: string, details: Record<string, unknown> = {}) {
  await sql`
    INSERT INTO admin_audit_log (license_id, action, details)
    VALUES (${licenseId ? licenseId : null}::uuid, ${action}, ${JSON.stringify(details)}::jsonb)
  `;
}
