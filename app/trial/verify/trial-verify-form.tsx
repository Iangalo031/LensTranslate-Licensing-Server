"use client";

import { useState } from "react";

type VerifyState =
  | { kind: "ready" }
  | { kind: "loading" }
  | { kind: "success"; licenseKey: string; emailed: boolean }
  | { kind: "error"; message: string };

export function TrialVerifyForm({ token }: { token: string }) {
  const [state, setState] = useState<VerifyState>({ kind: "ready" });

  async function activate() {
    setState({ kind: "loading" });
    try {
      const response = await fetch("/v1/trials/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(payload.error ?? "Could not verify this trial link."));
      setState({ kind: "success", licenseKey: String(payload.licenseKey ?? ""), emailed: Boolean(payload.licenseEmailSent) });
    } catch (error) {
      setState({ kind: "error", message: error instanceof Error ? error.message : "Could not verify this trial link." });
    }
  }

  if (state.kind === "success") {
    return <div className="stack">
      <div className="notice">Your free trial is active. Save this license key and enter it in LensTranslate.</div>
      <div className="keybox">{state.licenseKey}</div>
      <p className="small muted">{state.emailed ? "We also sent a copy to your verified email." : "Copy it now—email delivery was unavailable, so this is the only copy shown."}</p>
    </div>;
  }

  return <div className="stack">
    <p className="muted">Click below to create your 10,000-character, seven-day LensTranslate free trial.</p>
    {state.kind === "error" && <div className="notice trialError">{state.message}</div>}
    <button className="btn primary" type="button" onClick={activate} disabled={state.kind === "loading"}>{state.kind === "loading" ? "Activating…" : "Activate my free trial"}</button>
  </div>;
}
