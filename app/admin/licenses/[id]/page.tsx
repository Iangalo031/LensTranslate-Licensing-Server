import { redirect, notFound } from "next/navigation";
import { isAdmin } from "../../../../lib/admin-auth";
import { sql } from "../../../../lib/db";
import { effectiveEntitlement, getCurrentUsage, getLicenseById, planDefaults } from "../../../../lib/license";

export const dynamic = "force-dynamic";

export default async function LicenseDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ newKey?: string; created?: string; error?: string; resent?: string }> }) {
  if (!(await isAdmin())) redirect("/admin/login");
  const { id } = await params;
  const query = await searchParams;
  const foundLicense = await getLicenseById(id);
  if (!foundLicense) return notFound();
  const license = foundLicense;
  const entitlement = effectiveEntitlement(license);
  const usage = await getCurrentUsage(id);
  const devices = await sql`SELECT id, device_name, app_name, first_activated_at, last_seen_at, revoked_at FROM devices WHERE license_id=${id}::uuid ORDER BY first_activated_at DESC`;
  const audits = await sql`SELECT action, details, created_at FROM admin_audit_log WHERE license_id=${id}::uuid ORDER BY created_at DESC LIMIT 25`;
  const defaults = planDefaults(license.plan_code);

  return <main className="shell">
    <div className="topbar">
      <div className="brand"><a className="logo" href="/admin">LT</a><div><a href="/admin">LensTranslate Admin</a><div className="small muted">Manage license</div></div></div>
      <a className="btn" href="/admin">← Back</a>
    </div>

    {query.resent === "1" && <div className="notice" style={{marginBottom:16}}>License key email sent successfully.</div>}
    {query.resent === "0" && <div className="notice" style={{marginBottom:16,borderColor:"#6e3942",color:"#ffc0c8"}}>Could not send the license email. Check RESEND_API_KEY and LICENSE_FROM_EMAIL.</div>}
    {query.newKey && <div className="card" style={{marginBottom:16,borderColor:"#2c6685"}}><div className="kicker">Copy this now</div><h2 className="sectionTitle">New license key</h2><div className="keybox">{query.newKey}</div><p className="small muted">For security, the raw key is not stored. If it is lost, rotate it to generate another one.</p></div>}

    <div className="grid grid3" style={{marginBottom:16}}>
      <div className="card"><div className="muted small">ACCESS</div><div className="metric" style={{fontSize:22}}>{entitlement.active ? "ACTIVE" : "INACTIVE"}</div><div className="small muted">{entitlement.accessSource} · {entitlement.plan}</div></div>
      <div className="card"><div className="muted small">{license.plan_code === "trial" ? "TRIAL USAGE" : "MONTHLY USAGE"}</div><div className="metric" style={{fontSize:22}}>{usage.toLocaleString()} / {entitlement.characterLimit > 0 ? entitlement.characterLimit.toLocaleString() : "∞"}</div>{license.plan_code === "trial" && <div className="small muted">Ends {license.trial_expires_at ? new Date(license.trial_expires_at).toLocaleString() : "not set"}</div>}</div>
      <div className="card"><div className="muted small">LICENSE KEY</div><div className="metric" style={{fontSize:22}}>•••• {license.license_key_last4}</div><div className="small muted">{license.email}</div></div>
    </div>

    <div className="grid" style={{gridTemplateColumns:"repeat(2,minmax(0,1fr))",alignItems:"start"}}>
      <section className="card stack">
        <div><div className="kicker">Subscription</div><h2 className="sectionTitle" style={{marginTop:5}}>Plan & access controls</h2></div>
        <form method="post" action={`/api/admin/licenses/${id}/update`} className="stack">
          <div className="formgrid">
            <div><label>Plan</label><select name="planCode" defaultValue={license.plan_code}><option value="pro_monthly">Legacy Pro · 250k/mo</option><option value="power_monthly">Pro · 1M/mo</option><option value="pro_annual">Legacy Annual Pro · 250k/mo</option><option value="power_annual">Pro Annual · 1M/mo</option><option value="trial">Free Trial · 10k / 7 days</option></select></div>
            <div><label>Billing status</label><input className="input" value={license.billing_status} readOnly/></div>
            <div><label>{license.plan_code === "trial" ? "Trial character allowance" : "Monthly character override"}</label><input className="input" name="characterLimitOverride" type="number" min="0" defaultValue={license.character_limit_override ?? ""} placeholder={`${defaults.characterLimit.toLocaleString()} (plan default)`}/>{license.plan_code === "trial" && <div className="small muted" style={{marginTop:5}}>Only 10,000 standard or 30,000 verified is accepted.</div>}</div>
            <div><label>Device limit override</label><input className="input" name="deviceLimitOverride" type="number" min="1" max="20" defaultValue={license.device_limit_override ?? ""} placeholder={`${defaults.deviceLimit} (plan default)`}/></div>
          </div>
          <div><label>Internal notes</label><textarea name="notes" rows={4} defaultValue={(license as unknown as {internal_notes?: string}).internal_notes ?? ""} placeholder="Private notes, e.g. sister lifetime account"/></div>
          <label style={{display:"flex",alignItems:"center",gap:8,color:"#ffbec6"}}><input type="checkbox" name="blocked" defaultChecked={license.blocked}/> Suspend this license</label>
          <button className="btn primary" type="submit">Save changes</button>
        </form>

        <div style={{height:1,background:"#1c2d40",margin:"4px 0"}}/>
        <div className="sectionTitle">Complimentary access</div>
        <form method="post" action={`/api/admin/licenses/${id}/grant`} className="stack">
          <div><label>Grant</label><select name="grant" defaultValue="30days"><option value="30days">1 month free</option><option value="lifetime">Lifetime free</option><option value="custom">Custom end date</option><option value="clear">Clear complimentary access</option></select></div>
          <div><label>Custom end date (only used for custom)</label><input className="input" type="datetime-local" name="until"/></div>
          <div><label>Reason / note</label><input className="input" name="note" placeholder="e.g. Family complimentary access"/></div>
          <button className="btn" type="submit">Apply access grant</button>
        </form>
        <div className="notice small">Current: {license.lifetime_access ? "Lifetime free" : license.manual_access_until ? `Free until ${new Date(license.manual_access_until).toLocaleString()}` : "No manual grant"}.</div>
      </section>

      <section className="stack">
        <div className="card">
          <div className="row space"><div><div className="kicker">Devices</div><h2 className="sectionTitle" style={{marginTop:5}}>Activations</h2></div><form method="post" action={`/api/admin/licenses/${id}/devices/revoke-all`}><button className="btn danger" type="submit">Revoke all</button></form></div>
          <div className="tablewrap"><table><thead><tr><th>Device</th><th>Last seen</th><th>Status</th><th></th></tr></thead><tbody>{devices.map((d: unknown) => {const row=d as Record<string,unknown>; return <tr key={String(row.id)}><td><div style={{fontWeight:700}}>{String(row.device_name || "Windows device")}</div><div className="small muted">{String(row.app_name || "LensTranslate")}</div></td><td className="small">{new Date(String(row.last_seen_at)).toLocaleString()}</td><td><span className={`pill ${row.revoked_at ? "bad":"ok"}`}>{row.revoked_at ? "REVOKED":"ACTIVE"}</span></td><td>{!row.revoked_at && <form method="post" action={`/api/admin/licenses/${id}/devices/${String(row.id)}/revoke`}><button className="btn soft" type="submit">Revoke</button></form>}</td></tr>})}</tbody></table></div>
        </div>

        <div className="card">
          <div className="kicker">Maintenance</div><h2 className="sectionTitle" style={{marginTop:5}}>License tools</h2>
          <div className="row"><form method="post" action={`/api/admin/licenses/${id}/reset-usage`}><button className="btn" type="submit">Reset month usage</button></form><form method="post" action={`/api/admin/licenses/${id}/resend-key`}><button className="btn" type="submit">Resend key email</button></form><form method="post" action={`/api/admin/licenses/${id}/rotate-key`}><button className="btn danger" type="submit">Rotate license key</button></form></div>
          <p className="small muted">Rotating the key revokes all current devices. The new raw key is shown once.</p>
        </div>

        <div className="card">
          <div className="kicker">Audit trail</div><h2 className="sectionTitle" style={{marginTop:5}}>Recent admin actions</h2>
          <div className="stack">{audits.length ? audits.map((a: unknown,i: number) => {const row=a as Record<string,unknown>; return <div key={i} style={{paddingBottom:10,borderBottom:"1px solid #1b2b3e"}}><div style={{fontWeight:700}}>{String(row.action).replaceAll("_"," ")}</div><div className="small muted">{new Date(String(row.created_at)).toLocaleString()}</div></div>}) : <div className="muted small">No admin actions yet.</div>}</div>
        </div>
      </section>
    </div>
  </main>;
}
