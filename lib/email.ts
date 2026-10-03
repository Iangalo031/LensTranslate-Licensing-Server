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

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[char] ?? char));
}
