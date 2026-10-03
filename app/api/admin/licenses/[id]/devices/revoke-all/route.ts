import { NextRequest, NextResponse } from "next/server";
import { isAdmin } from "../../../../../../../lib/admin-auth";
import { sql } from "../../../../../../../lib/db";
import { audit } from "../../../../../../../lib/admin";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return NextResponse.redirect(new URL("/admin/login", request.url), 303);
  const { id } = await params;
  await sql`UPDATE devices SET revoked_at=now() WHERE license_id=${id}::uuid AND revoked_at IS NULL`;
  await audit(id, "all_devices_revoked");
  return NextResponse.redirect(new URL(`/admin/licenses/${id}`, request.url), 303);
}
