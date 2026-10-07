import { TrialRequestForm } from "./trial-request-form";

export default function TrialPage() {
  const publicSite = process.env.PUBLIC_SITE_URL || "https://lenstranslate-live.diomangay.chatgpt.site";
  return <main className="shell">
    <div className="topbar">
      <a className="brand" href={publicSite}><div className="logo">LT</div><div>LensTranslate</div></a>
      <a className="btn soft" href={publicSite}>← Back to website</a>
    </div>
    <div className="card" style={{maxWidth:620,margin:"8vh auto"}}>
      <div className="kicker">Free trial</div>
      <h1 className="heroTitle">Try LensTranslate with 10,000 free characters.</h1>
      <p className="muted">Your trial lasts seven days, works on one Windows device, and starts only after you verify your email. No card required.</p>
      <div className="row" style={{margin:"18px 0"}}>
        <span className="pill info">10,000 characters total</span>
        <span className="pill info">7 days</span>
        <span className="pill info">1 device</span>
      </div>
      <div style={{margin:"22px 0",padding:18,borderRadius:14,background:"rgba(4,14,25,.46)",border:"1px solid #1d3952"}}><TrialRequestForm /></div>
      <p className="small muted">The free trial is one per verified email and one per Windows device. Early-access, reviewer, and referral upgrades are handled separately.</p>
    </div>
  </main>;
}
