"use client";

import { FormEvent, useState } from "react";

type FormState = { kind: "idle" | "success" | "error"; message: string };

export function TrialRequestForm() {
  const [state, setState] = useState<FormState>({ kind: "idle", message: "" });
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSubmitting(true);
    setState({ kind: "idle", message: "" });
    try {
      const response = await fetch("/v1/trials/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: String(form.get("email") ?? ""),
          displayName: String(form.get("displayName") ?? ""),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(payload.error ?? "Could not start your free trial."));
      setState({ kind: "success", message: String(payload.message ?? "Check your inbox for a verification link.") });
    } catch (error) {
      setState({ kind: "error", message: error instanceof Error ? error.message : "Could not start your free trial." });
    } finally {
      setSubmitting(false);
    }
  }

  return <form className="stack" onSubmit={submit} noValidate>
    <div>
      <label htmlFor="trial-name">Name <span className="muted">(optional)</span></label>
      <input id="trial-name" className="input" name="displayName" autoComplete="name" maxLength={120} placeholder="Your name" />
    </div>
    <div>
      <label htmlFor="trial-email">Email</label>
      <input id="trial-email" className="input" name="email" type="email" autoComplete="email" required placeholder="you@example.com" />
    </div>
    {state.kind !== "idle" && <div className={`notice ${state.kind === "error" ? "trialError" : ""}`}>{state.message}</div>}
    <button className="btn primary" type="submit" disabled={submitting}>{submitting ? "Sending verification…" : "Email my verification link"}</button>
  </form>;
}
