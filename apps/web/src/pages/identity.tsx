import { useState } from "react";
import { generateIdentity, exportIdentityBackup, importIdentityBackup, checkPassphrase, type BackupFile } from "@tessera/identity";
import { NET } from "../config";
import { loadIdentity, saveIdentity, kvGet } from "../store";
import { Msg, useAsync, download } from "../ui";

export function IdentityPage() {
  const { data: id, reload } = useAsync(() => loadIdentity(), []);
  const [pass, setPass] = useState(""); const [pass2, setPass2] = useState(""); const [msg, setMsg] = useState<{ k: "ok" | "bad" | ""; t: string } | null>(null);
  const [busy, setBusy] = useState(false); const [file, setFile] = useState<File | null>(null);
  const scope = { chainId: NET.chainId, kernelPath: NET.kernelPath ?? "none" };
  async function create() { setBusy(true); try { await saveIdentity(await generateIdentity(), null); reload(); setMsg({ k: "ok", t: "Identity created on this device. Now make a backup before you claim anything." }); } finally { setBusy(false); } }
  async function backup() {
    const w = checkPassphrase(pass); if (w) return setMsg({ k: "bad", t: w });
    if (pass !== pass2) return setMsg({ k: "bad", t: "The two passphrases differ." });
    setBusy(true);
    try { const cur = await loadIdentity(); if (!cur) return; const f = await exportIdentityBackup(cur, scope, pass);
      download(`tessera-identity-${cur.subjectId.slice(0, 10)}.json`, JSON.stringify(f)); await saveIdentity(cur, Date.now()); setPass(""); setPass2(""); reload();
      setMsg({ k: "ok", t: "Backup downloaded. Keep it, and the passphrase, somewhere safe. Without both there is no recovery." }); }
    catch (e) { setMsg({ k: "bad", t: (e as Error).message }); } finally { setBusy(false); }
  }
  async function restore() {
    if (!file) return; setBusy(true);
    try { const f = JSON.parse(await file.text()) as BackupFile; const idn = await importIdentityBackup(f, pass, scope); await saveIdentity(idn, Date.now()); reload(); setPass(""); setMsg({ k: "ok", t: "Identity restored." }); }
    catch (e) { setMsg({ k: "bad", t: "Could not restore: wrong passphrase, damaged file, or a backup for a different network." }); void e; } finally { setBusy(false); }
  }
  void kvGet;
  return <main><h1>My identity</h1>
    <p className="lede">A key stored only on this device. It signs your claim; it holds no money and needs no fees. Anyone who has your backup and passphrase is you, so guard both.</p>
    {msg && <Msg kind={msg.k}>{msg.t}</Msg>}
    {!id ? <div className="card"><p>No identity on this device for {NET.label}.</p><button onClick={create} disabled={busy}>Create identity</button></div> :
      <div className="card"><dl className="kv"><dt>Subject</dt><dd className="mono">{id.subjectId}</dd><dt>Backup</dt><dd>{id.backedUpAt ? `Saved ${new Date(id.backedUpAt).toLocaleString()}` : <strong>Not backed up. Claiming is blocked until you do.</strong>}</dd></dl></div>}
    {id && <form className="card" onSubmit={(e) => { e.preventDefault(); void backup(); }} style={{ marginTop: 16 }}><h2 style={{ marginTop: 0 }}>Back up</h2>
      <label htmlFor="p1">Passphrase (10+ characters)</label><input id="p1" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />
      <label htmlFor="p2">Repeat passphrase</label><input id="p2" type="password" autoComplete="new-password" value={pass2} onChange={(e) => setPass2(e.target.value)} />
      <p><button disabled={busy}>Download encrypted backup</button></p></form>}
    <form className="card" onSubmit={(e) => { e.preventDefault(); void restore(); }} style={{ marginTop: 16 }}><h2 style={{ marginTop: 0 }}>Restore</h2>
      <label htmlFor="bf">Backup file</label><input id="bf" type="file" accept="application/json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      <label htmlFor="p3">Passphrase</label><input id="p3" type="password" autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} />
      <p><button className="secondary" disabled={busy || !file}>Restore identity</button></p></form>
  </main>;
}
