import { redirect } from "next/navigation";
import { isAdmin } from "../../lib/admin-auth";
import { sql } from "../../lib/db";
import { currentPeriodMonth } from "../../lib/license";

export const dynamic = "force-dynamic";

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ q?: string; error?: string }> }) {
  if (!(await isAdmin())) redirect("/admin/login");
  const params = await searchParams;
  const q = (params.q ?? "").trim();
  const month = currentPeriodMonth();

  const metricRows = await sql`
    SELECT
      (SELECT count(*)::int FROM licenses) AS total_licenses,
      (SELECT count(*)::int FROM licenses WHERE blocked = false AND (CASE WHEN plan_code = 'trial' THEN trial_expires_at > now() AND billing_status IN ('active','on_trial','trialing','past_due_grace') ELSE lifetime_access = true OR manual_access_until > now() OR billing_access_until > now() OR billing_status IN ('active','on_trial','trialing','past_due_grace') END)) AS active_licenses,
      (SELECT count(*)::int FROM devices WHERE revoked_at IS NULL) AS active_devices,
      ((SELECT COALESCE(sum(characters_used),0)::bigint FROM usage_months WHERE period_month = ${month}) + (SELECT COALESCE(characters_reserved,0)::bigint FROM trial_pool_months WHERE period_month = ${month})) AS month_chars
  `;
  const metrics = metricRows[0] as Record<string, unknown>;

  const rows = q
    ? await sql`
      SELECT l.id, c.email, c.display_name, l.plan_code, l.billing_status, l.blocked, l.trial_expires_at,
        l.lifetime_access, l.manual_access_until, l.billing_access_until, l.license_key_last4,
        CASE WHEN l.plan_code = 'trial' THEN COALESCE(tu.characters_used,0)::bigint ELSE COALESCE(u.characters_used,0)::bigint END AS characters_used,
        (SELECT count(*)::int FROM devices d WHERE d.license_id=l.id AND d.revoked_at IS NULL) AS devices_active
      FROM licenses l JOIN customers c ON c.id=l.customer_id
      LEFT JOIN usage_months u ON u.license_id=l.id AND u.period_month=${month}
      LEFT JOIN trial_usage tu ON tu.license_id=l.id
      WHERE c.email ILIKE ${`%${q}%`} OR COALESCE(c.display_name,'') ILIKE ${`%${q}%`} OR l.license_key_last4 ILIKE ${`%${q}%`}
      ORDER BY l.updated_at DESC LIMIT 100
    `
    : await sql`
      SELECT l.id, c.email, c.display_name, l.plan_code, l.billing_status, l.blocked, l.trial_expires_at,
        l.lifetime_access, l.manual_access_until, l.billing_access_until, l.license_key_last4,
        CASE WHEN l.plan_code = 'trial' THEN COALESCE(tu.characters_used,0)::bigint ELSE COALESCE(u.characters_used,0)::bigint END AS characters_used,
        (SELECT count(*)::int FROM devices d WHERE d.license_id=l.id AND d.revoked_at IS NULL) AS devices_active
      FROM licenses l JOIN customers c ON c.id=l.customer_id
      LEFT JOIN usage_months u ON u.license_id=l.id AND u.period_month=${month}
      LEFT JOIN trial_usage tu ON tu.license_id=l.id
      ORDER BY l.updated_at DESC LIMIT 100
    `;

  return <main className="shell">
    <div className="topbar">
      <div className="brand"><div className="logo">LT</div><div>LensTranslate <span className="muted">Admin</span></div></div>
      <form method="post" action="/api/admin/logout"><button className="btn" type="submit">Sign out</button></form>
    </div>

    <div className="grid grid3" style={{marginBottom:16}}>
      <div className="card"><div className="muted small">TOTAL LICENSES</div><div className="metric">{Number(metrics.total_licenses ?? 0).toLocaleString()}</div></div>
      <div className="card"><div className="muted small">ACTIVE ACCESS</div><div className="metric">{Number(metrics.active_licenses ?? 0).toLocaleString()}</div></div>
      <div className="card"><div className="muted small">THIS MONTH</div><div className="metric">{Number(metrics.month_chars ?? 0).toLocaleString()} <span className="small muted">chars</span></div></div>
    </div>

    <div className="grid" style={{gridTemplateColumns:"minmax(0,2fr) minmax(320px,1fr)",alignItems:"start"}}>
      <section className="card">
        <div className="row space"><div><div className="kicker">Customers</div><h2 className="sectionTitle" style={{marginTop:5}}>Licenses & subscriptions</h2></div><span className="pill info">{Number(metrics.active_devices ?? 0)} active devices</span></div>
        <form className="search" method="get"><input className="input" name="q" defaultValue={q} placeholder="Search email, name, or key ending…"/><button className="btn" type="submit">Search</button></form>
        <div className="tablewrap"><table><thead><tr><th>Customer</th><th>Plan</th><th>Access</th><th>Usage</th><th>Devices</th><th></th></tr></thead>
        <tbody>{rows.map((r: unknown) => {
          const row = r as Record<string, unknown>;
          const manualActive = row.manual_access_until && new Date(String(row.manual_access_until)).getTime() > Date.now();
          const billingGrace = row.billing_access_until && new Date(String(row.billing_access_until)).getTime() > Date.now();
          const statusActive = ["active","on_trial","trialing","past_due_grace"].includes(String(row.billing_status));
          const trialActive = String(row.plan_code) === "trial" && Boolean(row.trial_expires_at) && new Date(String(row.trial_expires_at)).getTime() > Date.now() && statusActive;
          const nonTrialActive = String(row.plan_code) !== "trial" && Boolean(row.lifetime_access || manualActive || billingGrace || statusActive);
          const active = !Boolean(row.blocked) && (trialActive || nonTrialActive);
          return <tr key={String(row.id)}>
            <td><div style={{fontWeight:800}}>{String(row.display_name || row.email)}</div><div className="small muted">{String(row.email)} · ••••{String(row.license_key_last4)}</div></td>
            <td>{String(row.plan_code).replaceAll("_"," ")}</td>
            <td><span className={`pill ${active ? "ok" : row.blocked ? "bad" : "warn"}`}>{row.blocked ? "SUSPENDED" : row.lifetime_access ? "LIFETIME" : manualActive ? "FREE GRANT" : String(row.billing_status || "inactive").toUpperCase()}</span></td>
            <td>{Number(row.characters_used ?? 0).toLocaleString()}</td>
            <td>{Number(row.devices_active ?? 0)}</td>
            <td><a className="btn soft" href={`/admin/licenses/${String(row.id)}`}>Manage</a></td>
          </tr>;
        })}</tbody></table></div>
      </section>

      <aside className="card">
        <div className="kicker">Create manually</div><h2 className="sectionTitle" style={{marginTop:5}}>New complimentary license</h2>
        {params.error && <div className="notice">Please check the form and try again.</div>}
        <form method="post" action="/api/admin/licenses" className="stack">
          <div><label>Email</label><input className="input" name="email" type="email" required placeholder="customer@example.com"/></div>
          <div><label>Name</label><input className="input" name="displayName" placeholder="Optional"/></div>
          <div><label>Plan</label><select name="planCode" defaultValue="power_monthly"><option value="power_monthly">Pro · 1M/mo</option><option value="power_annual">Pro Annual · 1M/mo</option><option value="trial">Free Trial · 10k / 7 days</option></select></div>
          <div><label>Trial allowance</label><select name="trialAllowance" defaultValue="10000"><option value="10000">Standard · 10k</option><option value="30000">Verified only · 30k</option></select><div className="small muted" style={{marginTop:5}}>Use 30k only after you verify early access, a reviewer, or a referral.</div></div>
          <div><label>Access</label><select name="access" defaultValue="30days"><option value="30days">1 month free</option><option value="lifetime">Lifetime free</option><option value="paid">Mark active manually</option></select></div>
          <button className="btn primary" type="submit">Create license</button>
        </form>
      </aside>
    </div>
    <div className="footer">LensTranslate owner console · License keys are stored as one-way hashes. Raw keys are shown only when created or rotated.</div>
  </main>;
}
