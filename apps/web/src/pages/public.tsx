import { useState } from "react";
import { NET } from "../config";
import { kernelQuery, kernelRender, isId, when } from "../chain";
import { Msg, Status, useAsync, gnot } from "../ui";

function Offline({ r }: { r: { ok: false; code: string; message: string } }) {
  return <Msg kind={r.code === "NOT_DEPLOYED" ? "warn" : "bad"}><strong>{r.code === "NOT_DEPLOYED" ? "Not deployed here" : "Cannot read the chain"}.</strong> {r.message}</Msg>;
}
export function Home() {
  return <main>
    <h1>A right you hold, a voucher that works offline, a payment made once.</h1>
    <p className="lede">TESSERA lets a sponsor fund a benefit, an independent issuer confirm you qualify, and a provider serve you with no internet. The provider is paid exactly once from funds that were set aside in advance.</p>
    <div className="grid" role="list">
      <a className="card action" role="listitem" href="#/explore"><strong>Check a benefit</strong>See programmes, rules and what is funded.</a>
      <a className="card action" role="listitem" href="#/benefits"><strong>Use my benefit</strong>Pick a provider and show a voucher.</a>
      <a className="card action" role="listitem" href="#/provider"><strong>Serve a customer</strong>Scan vouchers offline, settle later.</a>
      <a className="card action" role="listitem" href="#/sponsor"><strong>Fund &amp; relay</strong>Pay fees for beneficiaries and fund programmes.</a>
    </div>
    <h2>How it works</h2>
    <ol>
      <li>Independent issuers record who qualifies. No single party decides.</li>
      <li>You create a key on this device. No account, no wallet, no fees for you.</li>
      <li>A sponsor relay submits your signed claim. Your right vests and cannot be taken back.</li>
      <li>You choose a provider. The money for that visit is reserved on chain.</li>
      <li>The provider scans your voucher offline, then settles on chain once.</li>
    </ol>
    <p className="small muted">Network: {NET.label}. Amounts are shown in GNOT but handled as whole micro-units (ugnot); the chain is the source of truth.</p>
  </main>;
}
export function Explore() {
  const { data, loading } = useAsync(async () => {
    const r = await kernelQuery("ListProgrammes", 0, 50);
    if (!r.ok) return r;
    const ids = [...r.value.matchAll(/"([a-z0-9._-]+)"/g)].map((m) => m[1]);
    return { ...r, ids };
  }, []);
  return <main><h1>Programmes</h1>
    {loading && <p role="status">Reading the chain…</p>}
    {data && !data.ok && <Offline r={data} />}
    {data && data.ok && ("ids" in data) && ((data as any).ids.length === 0 ? <Msg kind="">No programmes yet.</Msg> :
      <ul className="grid" style={{ listStyle: "none", padding: 0 }}>{(data as any).ids.map((id: string) => <li key={id}><a className="card action" href={`#/programme/${id}`}><strong>{id}</strong>Open details</a></li>)}</ul>)}
  </main>;
}
const row = (k: string, v: React.ReactNode) => <><dt>{k}</dt><dd>{v}</dd></>;
export function ProgrammePage({ id }: { id: string }) {
  const { data, loading } = useAsync(async () => {
    if (!isId(id)) return null;
    const [acc, render] = await Promise.all([kernelQuery("AccountingCSV", id), kernelRender(`p/${id}`)]);
    return { acc, render };
  }, [id]);
  if (!isId(id)) return <main><h1>Programme</h1><Msg kind="bad">Invalid programme id.</Msg></main>;
  const acc = data?.acc;
  const [F, U, E, R, P, X] = acc && acc.ok ? acc.value.split(",").map((x) => BigInt(x)) : [];
  return <main><h1>Programme <span className="mono">{id}</span></h1>
    {loading && <p role="status">Reading the chain…</p>}
    {acc && !acc.ok && <Offline r={acc} />}
    {acc && acc.ok && <>
      {acc.stale && <Msg kind="warn">The latest block is older than two minutes. Figures may be behind.</Msg>}
      <div className="card"><h2 style={{ marginTop: 0 }}>Money, by state</h2>
        <dl className="kv">{row("Funded in total", gnot(F!))}{row("Unallocated", gnot(U!))}{row("Vested to beneficiaries", gnot(E!))}{row("Reserved for a visit", gnot(R!))}{row("Paid to providers", gnot(P!))}{row("Refunded / released", gnot(X!))}</dl>
        <p>{F === U! + E! + R! + P! + X! ? <Status kind="ok">Balanced: funded = unallocated + vested + reserved + paid + refunded</Status> : <Status kind="bad">Accounting mismatch</Status>}</p>
        <p className="small muted">Read at block {acc.height} · {when(acc.blockTime)}</p></div>
      <p><a className="btn" href={`#/claim/${id}`}>Check my eligibility &amp; claim</a></p>
      {data!.render.ok && <details><summary>Native on-chain page (verbatim)</summary><pre className="mono" style={{ whiteSpace: "pre-wrap" }}>{data!.render.value}</pre></details>}
    </>}
  </main>;
}
export function Verify({ id }: { id?: string }) {
  const [q, setQ] = useState(id ?? ""); const [asked, setAsked] = useState(id ?? "");
  const { data, loading } = useAsync(async () => (asked && isId(asked) ? kernelQuery("ReservationCSV", asked) : null), [asked]);
  return <main><h1>Verify a reservation</h1><p className="lede">Paste a reservation id (starts with <span className="mono">r-</span>). This reads the chain directly; it needs no account and reveals no secret.</p>
    <form onSubmit={(e) => { e.preventDefault(); setAsked(q.trim()); }}><label htmlFor="rid">Reservation id</label><input id="rid" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" spellCheck={false} /><p><button type="submit">Check</button></p></form>
    {asked && !isId(asked) && <Msg kind="bad">That is not a valid id.</Msg>}
    {loading && <p role="status">Reading…</p>}
    {data && !data.ok && <Offline r={data} />}
    {data && data.ok && (() => { const [st, amt, a, s, prov, term, kv] = data.value.split(","); return <div className="card"><p><Status kind={st === "SETTLED" ? "ok" : st === "RESERVED" ? "warn" : "bad"}>{st}</Status></p>
      <dl className="kv">{row("Amount", gnot(amt))}{row("Accept by", when(Number(a)))}{row("Settle by", when(Number(s)))}{row("Provider", prov)}{row("Terminal", `${term} (key v${kv})`)}</dl>
      <p className="small muted">{st === "SETTLED" ? "Paid on chain once." : st === "RESERVED" ? "Funds are set aside; not yet paid." : "Funds went back to the entitlement or programme."}</p></div>; })()}
  </main>;
}
export function Help() {
  return <main><h1>Help &amp; developers</h1>
    <h2>If something goes wrong</h2>
    <ul><li><strong>“Not deployed”</strong>: this network has no TESSERA kernel yet. The app never invents data.</li>
      <li><strong>Lost your key?</strong> Without your passphrase-protected backup there is no recovery; nobody holds your key.</li>
      <li><strong>Offline accepted ≠ paid.</strong> Payment happens only when the provider settles on chain.</li></ul>
    <h2>For developers</h2>
    <p>Everything this app shows can be read with a plain query. Example: <span className="mono">gnokey query vm/qeval -data '{NET.kernelPath ?? "<kernel>"}.AccountingCSV("programme-id")'</span></p>
    <p>Read-only consumer B (an independent realm) exposes the same rights without importing consumer A.</p>
    <p className="small muted">Identity backups are encrypted with PBKDF2-SHA256 (600 000 iterations) + AES-GCM. Passphrases and keys never leave this device.</p>
  </main>;
}
