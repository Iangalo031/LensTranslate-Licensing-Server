export default function Home() {
  const publicSite = process.env.PUBLIC_SITE_URL || "https://lenstranslate-live.diomangay.chatgpt.site";
  return <main className="shell">
    <div className="topbar"><div className="brand"><div className="logo">LT</div>LensTranslate</div><a className="btn soft" href="/admin">Admin</a></div>
    <div className="card" style={{maxWidth:760,margin:"80px auto"}}>
      <div className="kicker">Production service</div>
      <h1 className="heroTitle">Licensing, devices, usage, and secure translation gateway.</h1>
      <p className="muted">This service keeps the Lingvanex provider key off the desktop app, validates subscriptions, enforces device limits, and tracks monthly source-character usage.</p>
      <div className="row" style={{marginTop:18}}><a className="btn primary" href="/trial">Start free trial</a><a className="btn" href={publicSite}>Open public website</a><a className="btn" href="/health">Health check</a></div>
    </div>
  </main>;
}
