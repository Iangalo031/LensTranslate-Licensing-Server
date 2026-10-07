import { TrialVerifyForm } from "./trial-verify-form";

export default async function VerifyTrialPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const params = await searchParams;
  const token = String(params.token ?? "").trim();
  const publicSite = process.env.PUBLIC_SITE_URL || "https://lenstranslate-live.diomangay.chatgpt.site";
  return <main className="shell">
    <div className="topbar">
      <a className="brand" href={publicSite}><div className="logo">LT</div><div>LensTranslate</div></a>
      <a className="btn soft" href={publicSite}>← Back to website</a>
    </div>
    <div className="card" style={{maxWidth:620,margin:"8vh auto"}}>
      <div className="kicker">Verify your email</div>
      <h1 className="heroTitle">Activate your LensTranslate free trial.</h1>
      {!token ? <div className="notice trialError">This verification link is incomplete. Start again from the free-trial page.</div> : <TrialVerifyForm token={token} />}
    </div>
  </main>;
}
