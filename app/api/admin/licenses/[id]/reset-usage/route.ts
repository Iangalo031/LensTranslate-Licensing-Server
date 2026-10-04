import { NextRequest, NextResponse } from "next/server";
import { isAdmin } from "../../../../../../lib/admin-auth";
import { sql } from "../../../../../../lib/db";
import { currentPeriodMonth } from "../../../../../../lib/license";
import { audit } from "../../../../../../lib/admin";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return NextResponse.redirect(new URL("/admin/login", request.url), 303);
  const { id } = await params;
  const month = currentPeriodMonth();

  // Keep an explicit zero row instead of deleting it. This makes the reset
  // deterministic for the translation gateway and easy to verify in admin.
  const rows = await sql`
    INSERT INTO usage_months (license_id, period_month, characters_used, updated_at)
    VALUES (${id}::uuid, ${month}, 0, now())
    ON CONFLICT (license_id, period_month)
    DO UPDATE SET characters_used = 0, updated_at = now()
    RETURNING characters_used
  `;
  const charactersUsed = Number(rows[0]?.characters_used ?? 0);
  await audit(id, "usage_reset", { month, charactersUsed, mode: "upsert_zero_v30_1" });
  return NextResponse.redirect(new URL(`/admin/licenses/${id}`, request.url), 303);
}
