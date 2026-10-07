export async function sendLicenseEmail(args: { to: string; licenseKey: string; planName: string }): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.LICENSE_FROM_EMAIL;
  if (!apiKey || !from || !args.to) return false;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [args.to],
      subject: "Your LensTranslate license",
      html: `<div style="font-family:Arial,sans-serif;line-height:1.6"><h2>LensTranslate</h2><p>Your <b>${escapeHtml(args.planName)}</b> license is ready.</p><p style="font-size:20px"><code>${escapeHtml(args.licenseKey)}</code></p><p>Keep this key private. You can activate up to the device limit allowed by your plan.</p></div>`,
    }),
  });
  return response.ok;
}

export async function sendTrialVerificationEmail(args: { to: string; verifyUrl: string }): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.LICENSE_FROM_EMAIL;
  if (!apiKey || !from || !args.to || !args.verifyUrl) return false;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [args.to],
      subject: "Verify your LensTranslate free trial",
      html: `<div style="font-family:Arial,sans-serif;line-height:1.6"><h2>LensTranslate</h2><p>Confirm this email to activate your <b>10,000-character / 7-day</b> free trial.</p><p><a href="${escapeHtml(args.verifyUrl)}" style="display:inline-block;padding:12px 16px;border-radius:8px;background:#1888cf;color:#ffffff;text-decoration:none;font-weight:700">Verify email and activate trial</a></p><p>This link expires in 30 minutes. If you did not request it, you can ignore this email.</p></div>`,
    }),
  });
  return response.ok;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[char] ?? char));
}
