import { NextRequest, NextResponse } from "next/server";
import { isAdmin } from "../../../../../../lib/admin-auth";
import { sql } from "../../../../../../lib/db";
import { encryptLicenseKey, generateLicenseKey, hashLicenseKey } from "../../../../../../lib/crypto";
import { audit } from "../../../../../../lib/admin";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return NextResponse.redirect(new URL("/admin/login", request.url), 303);
  const { id } = await params;
  const key = generateLicenseKey();
  const hash = hashLicenseKey(key);
  const ciphertext = encryptLicenseKey(key);
  const last4 = key.replace(/-/g, "").slice(-4);
  await sql`UPDATE licenses SET license_key_hash=${hash}, license_key_last4=${last4}, license_key_ciphertext=${ciphertext}, updated_at=now() WHERE id=${id}::uuid`;
  await sql`UPDATE devices SET revoked_at=now() WHERE license_id=${id}::uuid AND revoked_at IS NULL`;
  await audit(id, "license_key_rotated");
  const url = new URL(`/admin/licenses/${id}`, request.url);
  url.searchParams.set("newKey", key);
  return NextResponse.redirect(url, 303);
}
