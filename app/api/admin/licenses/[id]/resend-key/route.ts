import { NextRequest, NextResponse } from "next/server";
import { isAdmin } from "../../../../../../lib/admin-auth";
import { sql } from "../../../../../../lib/db";
import { decryptLicenseKey } from "../../../../../../lib/crypto";
import { planDefaults } from "../../../../../../lib/license";
import { sendLicenseEmail } from "../../../../../../lib/email";
import { audit } from "../../../../../../lib/admin";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return NextResponse.redirect(new URL("/admin/login", request.url), 303);
  const { id } = await params;
  const rows = await sql`
    SELECT l.license_key_ciphertext, l.plan_code, c.email
    FROM licenses l JOIN customers c ON c.id=l.customer_id
    WHERE l.id=${id}::uuid LIMIT 1
  `;
  if (!rows.length || !rows[0].license_key_ciphertext) return NextResponse.redirect(new URL(`/admin/licenses/${id}?error=resend`, request.url), 303);
  const key = decryptLicenseKey(String(rows[0].license_key_ciphertext));
  const sent = await sendLicenseEmail({ to: String(rows[0].email), licenseKey: key, planName: planDefaults(String(rows[0].plan_code)).name });
  await audit(id, "license_key_resent", { sent });
  return NextResponse.redirect(new URL(`/admin/licenses/${id}?resent=${sent ? "1" : "0"}`, request.url), 303);
}
