export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const q = await searchParams;
  return <main className="shell"><div className="login card">
    <div className="brand"><div className="logo">LT</div>LensTranslate Admin</div>
    <h1 style={{marginTop:28}}>Owner access</h1>
    <p className="muted">Manage subscriptions, complimentary access, devices, and usage.</p>
    {q.error === "rate" ? <p className="dangerText">Too many login attempts. Try again after the current 15-minute window.</p> : q.error ? <p className="dangerText">Incorrect email or password.</p> : null}
    <form method="post" action="/api/admin/login" className="stack" style={{marginTop:20}}>
      <div><label>Email</label><input className="input" type="email" name="email" required /></div>
      <div><label>Password</label><input className="input" type="password" name="password" required /></div>
      <button className="btn primary" type="submit">Sign in</button>
    </form>
  </div></main>;
}
