import { NextRequest, NextResponse } from "next/server";
import { createAdminSession, verifyAdminPassword } from "../../../../lib/admin-auth";
import { adminLoginAllowed, clearAdminLoginBucket } from "../../../../lib/admin-rate-limit";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const form = await request.formData();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const expectedEmail = (process.env.ADMIN_EMAIL ?? "").trim().toLowerCase();
  const ip = (request.headers.get("x-forwarded-for") ?? request.headers.get("x-real-ip") ?? "unknown").split(",")[0].trim();
  if (!(await adminLoginAllowed(ip))) {
    return NextResponse.redirect(new URL("/admin/login?error=rate", request.url), 303);
  }

  if (!expectedEmail || email !== expectedEmail || !verifyAdminPassword(password)) {
    return NextResponse.redirect(new URL("/admin/login?error=1", request.url), 303);
  }

  await clearAdminLoginBucket(ip);
  await createAdminSession();
  return NextResponse.redirect(new URL("/admin", request.url), 303);
}
