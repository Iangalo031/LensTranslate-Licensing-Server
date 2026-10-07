import { NextRequest, NextResponse } from "next/server";
import { isAdmin } from "../../../../../../lib/admin-auth";
import { sql } from "../../../../../../lib/db";
import { audit } from "../../../../../../lib/admin";
import { isPlanCode } from "../../../../../../lib/plans";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return NextResponse.redirect(new URL("/admin/login", request.url), 303);
  const { id } = await params;
  const form = await request.formData();
  const rawPlanCode = String(form.get("planCode") ?? "power_monthly");
  const blocked = form.get("blocked") === "on";
  const charRaw = String(form.get("characterLimitOverride") ?? "").trim();
  const deviceRaw = String(form.get("deviceLimitOverride") ?? "").trim();
  const notes = String(form.get("notes") ?? "").slice(0, 4000);
  if (!isPlanCode(rawPlanCode)) return NextResponse.redirect(new URL(`/admin/licenses/${id}?error=plan`, request.url), 303);
  const planCode = rawPlanCode;
  const parsedCharacterLimit = charRaw === "" ? null : Math.max(0, Number.parseInt(charRaw, 10) || 0);
  if (planCode === "trial" && parsedCharacterLimit !== null && ![10_000, 30_000].includes(parsedCharacterLimit)) {
    return NextResponse.redirect(new URL(`/admin/licenses/${id}?error=trial_limit`, request.url), 303);
  }
  const charOverride = parsedCharacterLimit;
  const deviceOverride = deviceRaw === "" ? null : Math.max(1, Number.parseInt(deviceRaw, 10) || 1);
  await sql`
    UPDATE licenses SET plan_code=${planCode}, blocked=${blocked}, character_limit_override=${charOverride},
      device_limit_override=${deviceOverride}, internal_notes=${notes}, updated_at=now()
    WHERE id=${id}::uuid
  `;
  await audit(id, "license_updated", { planCode, blocked, charOverride, deviceOverride });
  return NextResponse.redirect(new URL(`/admin/licenses/${id}`, request.url), 303);
}
