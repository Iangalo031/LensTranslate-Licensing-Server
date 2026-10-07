import { NextRequest, NextResponse } from "next/server";
import { sql } from "../../../../lib/db";
import { randomToken } from "../../../../lib/crypto";
import { sendTrialVerificationEmail } from "../../../../lib/email";
import { jsonError, readJson } from "../../../../lib/http";
import { hashTrialEmail, hashTrialVerificationToken, isPlausibleEmail, normalizeTrialEmail } from "../../../../lib/trial";

export const runtime = "nodejs";

const VERIFY_LINK_LIFETIME_MINUTES = 30;
const MAX_EMAIL_REQUESTS_PER_HOUR = 3;

function currentHour(date = new Date()): string {
  const bucket = new Date(date);
  bucket.setUTCMinutes(0, 0, 0);
  return bucket.toISOString();
}

function publicBaseUrl(request: NextRequest): string {
  const configured = (process.env.PUBLIC_APP_URL ?? "").trim().replace(/\/$/, "");
  return configured || request.nextUrl.origin;
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await readJson(request);
  } catch {
    return jsonError("Invalid request body.", 400);
  }

  const email = normalizeTrialEmail(String(body.email ?? ""));
  const displayName = String(body.displayName ?? "").trim().slice(0, 120);
  if (!isPlausibleEmail(email)) return jsonError("Enter a valid email address.", 400);

  const emailHash = hashTrialEmail(email);
  const rateRows = await sql`
    INSERT INTO trial_request_limits (subject_hash, bucket_hour, request_count, updated_at)
    VALUES (${emailHash}, ${currentHour()}::timestamptz, 1, now())
    ON CONFLICT (subject_hash, bucket_hour)
    DO UPDATE SET request_count = trial_request_limits.request_count + 1, updated_at = now()
    RETURNING request_count
  `;
  if (Number(rateRows[0]?.request_count ?? 1) > MAX_EMAIL_REQUESTS_PER_HOUR) {
    return jsonError("Too many verification requests. Please wait an hour and try again.", 429);
  }

  // Do not reveal whether an address already has a license. It also prevents
  // a paid customer from receiving an additional free-trial key.
  const existing = await sql`
    SELECT 1
    FROM customers c
    JOIN licenses l ON l.customer_id = c.id
    WHERE lower(c.email) = ${email}
    LIMIT 1
  `;
  if (existing.length) {
    return NextResponse.json({ ok: true, message: "If this email is eligible, a verification link has been sent." });
  }

  const token = randomToken(32);
  const tokenHash = hashTrialVerificationToken(token);
  const expiresAt = new Date(Date.now() + VERIFY_LINK_LIFETIME_MINUTES * 60_000).toISOString();

  await sql`
    DELETE FROM trial_verifications
    WHERE email_hash = ${emailHash}
      AND consumed_at IS NULL
  `;
  await sql`
    INSERT INTO trial_verifications (email, email_hash, display_name, token_hash, expires_at)
    VALUES (${email}, ${emailHash}, ${displayName || null}, ${tokenHash}, ${expiresAt}::timestamptz)
  `;

  const verifyUrl = `${publicBaseUrl(request)}/trial/verify?token=${encodeURIComponent(token)}`;
  const sent = await sendTrialVerificationEmail({ to: email, verifyUrl });
  if (!sent) {
    await sql`DELETE FROM trial_verifications WHERE token_hash = ${tokenHash}`;
    return jsonError("We could not send the verification email. Please try again later.", 503);
  }

  return NextResponse.json({ ok: true, message: "Check your inbox for a LensTranslate verification link." });
}
