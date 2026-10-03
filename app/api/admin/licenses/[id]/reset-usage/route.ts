import { NextRequest, NextResponse } from "next/server";
import { isAdmin } from "../../../../../../lib/admin-auth";
import { sql } from "../../../../../../lib/db";
import { currentPeriodMonth } from "../../../../../../lib/license";
import { audit } from "../../../../../../lib/admin";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return NextResponse.redirect(new URL("/admin/login", request.url), 303);
  const { id } = await params;
  const month = currentPeriodMonth();
  await sql`DELETE FROM usage_months WHERE license_id=${id}::uuid AND period_month=${month}`;
  await audit(id, "usage_reset", { month });
  return NextResponse.redirect(new URL(`/admin/licenses/${id}`, request.url), 303);
}
