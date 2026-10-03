import { NextRequest, NextResponse } from "next/server";
import { isAdmin } from "../../../../../../../../lib/admin-auth";
import { sql } from "../../../../../../../../lib/db";
import { audit } from "../../../../../../../../lib/admin";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string; deviceId: string }> }) {
  if (!(await isAdmin())) return NextResponse.redirect(new URL("/admin/login", request.url), 303);
  const { id, deviceId } = await params;
  await sql`UPDATE devices SET revoked_at=now() WHERE id=${deviceId}::uuid AND license_id=${id}::uuid`;
  await audit(id, "device_revoked", { deviceId });
  return NextResponse.redirect(new URL(`/admin/licenses/${id}`, request.url), 303);
}
