import { NextRequest, NextResponse } from "next/server";
import { isAdmin } from "../../../../../../lib/admin-auth";
import { sql } from "../../../../../../lib/db";
import { audit } from "../../../../../../lib/admin";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return NextResponse.redirect(new URL("/admin/login", request.url), 303);
  const { id } = await params;
  const form = await request.formData();
  const grant = String(form.get("grant") ?? "");
  const note = String(form.get("note") ?? "").trim().slice(0, 500);
  let lifetime = false;
  let until: string | null = null;
  if (grant === "30days") until = new Date(Date.now() + 30 * 86400000).toISOString();
  else if (grant === "lifetime") lifetime = true;
  else if (grant === "custom") {
    const raw = String(form.get("until") ?? "");
    const d = new Date(raw);
    if (!raw || Number.isNaN(d.getTime())) return NextResponse.redirect(new URL(`/admin/licenses/${id}?error=grant`, request.url), 303);
    until = d.toISOString();
  } else if (grant === "clear") {
    lifetime = false;
    until = null;
  }

  await sql`
    UPDATE licenses SET lifetime_access=${lifetime}, manual_access_until=${until},
      manual_access_reason=${note || (grant === "lifetime" ? "Lifetime complimentary access" : grant === "30days" ? "30-day complimentary access" : null)},
      updated_at=now()
    WHERE id=${id}::uuid
  `;
  await audit(id, "manual_access_changed", { grant, until, note });
  return NextResponse.redirect(new URL(`/admin/licenses/${id}`, request.url), 303);
}
