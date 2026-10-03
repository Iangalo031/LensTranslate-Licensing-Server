import { NextResponse } from "next/server";
export const runtime = "nodejs";
export async function GET() {
  return NextResponse.json({ status: "ok", service: "LensTranslate Licensing", time: new Date().toISOString() });
}
