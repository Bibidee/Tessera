import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { encodeTerminalPoP } from "@tessera/codec";
import { generateIdentity, signBytes } from "@tessera/identity";
import { Terminal, openTerminalDb, COPY, type CachedReservation, type OutboxItem, type Refusal } from "@tessera/offline";
import { NET, KERNEL_PATH, STORAGE_NS } from "../config";
import { kernelQuery, isId, status } from "../chain";
import { kvGet, kvSet, type StoredIdentity } from "../store";
import { Msg, Status, useAsync, useOnline, Copy, gnokeyCall, gnot } from "../ui";

interface TermCfg { providerId: string; terminalId: string; keyVersion: number }
const TKEY = "terminal-key", TCFG = "terminal-cfg";

export function ProviderPage() {
  const { data: key, reload: rk } = useAsync(() => kvGet<StoredIdentity>(TKEY), []);
  const { data: cfg, reload: rc } = useAsync(() => kvGet<TermCfg>(TCFG), []);
  const [prov, setProv] = useState(""); const [term, setTerm] = useState(""); const [msg, setMsg] = useState("");
  const [cmd, setCmd] = useState("");
  async function makeKey() { const i = await generateIdentity(); await kvSet(TKEY, { ...i, backedUpAt: null, createdAt: Date.now() }); rk(); }
  async function popCommand() {
    if (!key || !isId(prov) || !isId(term)) return setMsg("Enter a provider id and a terminal id (lowercase letters, digits, . _ -).");
    const cur = await kernelQuery("TerminalCSV", prov, term);
    const kv = cur.ok && cur.value ? Number(cur.value.split(",")[0]) + 1 : 1;
    const sig = await signBytes(key, encodeTerminalPoP({ chainId: NET.chainId, kernelPath: KERNEL_PATH!, providerId: prov, terminalId: term, keyVersion: BigInt(kv), pubkeyHex: key.publicKeyHex }));
    setCmd(gnokeyCall("RegisterTerminal", [prov, term, key.publicKeyHex, sig], { pkg: KERNEL_PATH ?? undefined }));
    await kvSet(TCFG, { providerId: prov, terminalId: term, keyVersion: kv } satisfies TermCfg); rc();
    setMsg("Run this command with the provider's controller key. The terminal key signs only receipts; it cannot move money.");
  }
  if (!KERNEL_PATH) return <main><h1>Provider terminal</h1><Msg kind="warn">TESSERA is not deployed on {NET.label}.</Msg></main>;
  return <main><h1>Provider terminal</h1>
    <p className="lede">Accept vouchers with no internet, then settle on chain later. Acceptance on this screen is not payment.</p>
    {!key ? <div className="card"><p>This terminal needs its own signing key. It stays on this device.</p><button onClick={makeKey}>Create terminal key</button></div> :
      !cfg ? <form className="card" onSubmit={(e) => { e.preventDefault(); void popCommand(); }}>
        <label htmlFor="pv">Provider id</label><input id="pv" value={prov} onChange={(e) => setProv(e.target.value.trim())} />
        <label htmlFor="tm">Terminal id</label><input id="tm" value={term} onChange={(e) => setTerm(e.target.value.trim())} />
        <p><button>Prepare registration</button></p>{msg && <Msg kind="">{msg}</Msg>}</form> :
        <Console key={cfg.keyVersion + cfg.terminalId} cfg={cfg} signKey={key} cmd={cmd} />}
    {cmd && !cfg && null}
  </main>;
}

function Console({ cfg, signKey, cmd }: { cfg: TermCfg; signKey: StoredIdentity; cmd: string }) {
  const online = useOnline();
  const [term, setTerm] = useState<Terminal | null>(null); const [tick, setTick] = useState(0);
  const [input, setInput] = useState(""); const [res, setRes] = useState<{ ok: boolean; text: string } | null>(null); const [scanOk, setScanOk] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => { let live = true; openTerminalDb(`${STORAGE_NS}:term:${cfg.providerId}:${cfg.terminalId}`).then((db) => { if (live) setTerm(new Terminal(db, { chainId: NET.chainId, kernelPath: KERNEL_PATH!, providerId: cfg.providerId, terminalId: cfg.terminalId, keyVersion: cfg.keyVersion, maxCacheAgeSec: 24 * 3600, clockSkewSec: 60 }, signKey.privateKey)); }); return () => { live = false; }; }, [cfg, signKey]);
  const { data: st } = useAsync(async () => (term ? term.status() : null), [term, tick]);
  const reg = useAsync(() => kernelQuery("TerminalCSV", cfg.providerId, cfg.terminalId), [tick]);
  const registered = reg.data && reg.data.ok && reg.data.value && reg.data.value.split(",")[2] === signKey.publicKeyHex && Number(reg.data.value.split(",")[0]) === cfg.keyVersion;

  async function sync() {
    if (!term) return; setMsg("Synchronising…");
    try {
      const s = await status(); if (!s.ok) return setMsg(s.message);
      if (s.stale) return setMsg("Chain data is stale; not refreshing the offline cache from it.");
      const rows: CachedReservation[] = []; let off = 0;
      for (;;) {
        const r = await kernelQuery("ReservationRows", cfg.providerId, off, 100); if (!r.ok) return setMsg(r.message);
        const lines = r.value ? r.value.split("\n") : []; if (!lines.length) break;
        for (const l of lines) { const [id, ent, prog, tid, kv, c, amt, a, sset, stt] = l.split(",");
          if (tid === cfg.terminalId && stt === "RESERVED") rows.push({ reservationId: id, entitlementId: ent, programmeId: prog, providerId: cfg.providerId, terminalId: tid, keyVersion: Number(kv), commitmentHex: c, amountUgnot: amt, acceptBy: Number(a), settleBy: Number(sset), status: "RESERVED" }); }
        off += lines.length; if (lines.length < 100) break;
      }
      await term.applySync({ chainId: s.chainId, kernelPath: KERNEL_PATH!, chainTimeAtSync: s.blockTime, chainHeight: s.height }, rows);
      setMsg(`Synchronised ${rows.length} reservation(s) at block ${s.height}. You can go offline now.`); setTick((x) => x + 1);
    } catch (e) { setMsg("Sync failed: " + (e as Error).message); }
  }
  async function check(accept: boolean) {
    if (!term || !input.trim()) return; setRes(null);
    const r = accept ? await term.accept(input.trim()) : await term.scan(input.trim());
    if (!r.ok) setRes({ ok: false, text: COPY[r.reason as Refusal] });
    else if (accept) { setRes({ ok: true, text: COPY.ACCEPTED }); setInput(""); setScanOk(false); setTick((x) => x + 1); }
    else { setScanOk(true); setRes({ ok: true, text: `Valid for ${gnot((r as any).reservation.amountUgnot)}. Provide the service, then press “Confirm service delivered”.` }); }
  }
  const queue = st?.queue ?? [];
  return <>
    <div className="card"><dl className="kv"><dt>Terminal</dt><dd className="mono">{cfg.providerId} / {cfg.terminalId} (key v{cfg.keyVersion})</dd>
      <dt>On chain</dt><dd>{registered ? <Status kind="ok">Registered</Status> : <Status kind="warn">Not registered yet</Status>}</dd>
      <dt>Network</dt><dd>{online ? "Online" : "Offline"}</dd>
      <dt>Cache</dt><dd>{st?.meta ? `${st.cachedReservations} reservation(s), synchronised ${new Date(st.meta.syncedAtLocal * 1000).toLocaleString()}` : "Never synchronised"}</dd></dl>
      {!registered && cmd && <><p>Register this terminal:</p><pre className="mono" style={{ whiteSpace: "pre-wrap" }}>{cmd}</pre><Copy text={cmd} /></>}
      <p><button onClick={sync} disabled={!online}>Synchronise now</button></p>{msg && <Msg kind="">{msg}</Msg>}</div>
    <h2>Scan a voucher</h2>
    <Camera onCode={(c) => { setInput(c); setScanOk(false); setRes(null); }} />
    <label htmlFor="code">Or type / paste the code</label><textarea id="code" value={input} onChange={(e) => { setInput(e.target.value); setScanOk(false); setRes(null); }} spellCheck={false} autoComplete="off" />
    <p className="row"><button className="secondary" onClick={() => check(false)} disabled={!term || !input.trim()}>Check voucher</button>
      <button onClick={() => check(true)} disabled={!scanOk}>Confirm service delivered</button></p>
    {res && <Msg kind={res.ok ? "ok" : "bad"}><strong>{res.ok ? "✔ " : "✖ "}</strong>{res.text}</Msg>}
    <h2>Settlement queue</h2>
    {queue.length === 0 ? <p className="muted">Nothing waiting.</p> : <div className="tablewrap"><table><thead><tr><th>Reservation</th><th>State</th><th>Settle</th></tr></thead><tbody>
      {queue.map((q: OutboxItem) => <tr key={q.reservationId}><td className="mono">{q.reservationId}</td><td>{q.status}</td><td>{q.status === "confirmed" ? "Paid" : <Settle q={q} onDone={async () => { await term!.setOutboxStatus(q.reservationId, "submitted"); setTick((x) => x + 1); }} />}</td></tr>)}</tbody></table></div>}
  </>;
}

function Settle({ q, onDone }: { q: OutboxItem; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const cmd = gnokeyCall("Redeem", [q.reservationId, q.ref, q.secretHex, q.acceptedLocal, q.acceptNonceHex, q.sigHex], { pkg: KERNEL_PATH ?? undefined, key: "<provider-controller-key>" });
  return <>{!open ? <button className="secondary" onClick={() => setOpen(true)}>Settlement command</button> : <div>
    <p className="small">Contains the voucher secret. Run it with the provider's controller key, directly (not via a script), before the settle-by time.</p>
    <pre className="mono" style={{ whiteSpace: "pre-wrap" }}>{cmd}</pre><p className="row"><Copy text={cmd} /><button className="secondary" onClick={onDone}>Mark submitted</button></p></div>}</>;
}

function Camera({ onCode }: { onCode: (c: string) => void }) {
  const v = useRef<HTMLVideoElement>(null); const [on, setOn] = useState(false); const [err, setErr] = useState("");
  useEffect(() => {
    if (!on) return; let stop = false; let stream: MediaStream | undefined; const canvas = document.createElement("canvas");
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }); if (!v.current) return; v.current.srcObject = stream; await v.current.play();
        const loop = () => { if (stop || !v.current) return; const el = v.current;
          if (el.videoWidth) { canvas.width = el.videoWidth; canvas.height = el.videoHeight; const c = canvas.getContext("2d", { willReadFrequently: true })!; c.drawImage(el, 0, 0);
            const d = c.getImageData(0, 0, canvas.width, canvas.height); const r = jsQR(d.data, d.width, d.height); if (r?.data) { onCode(r.data); setOn(false); return; } }
          setTimeout(loop, 150); };
        loop();
      } catch { setErr("Camera not available. Type or paste the code instead."); setOn(false); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [on, onCode]);
  return <div>{on && <video ref={v} playsInline muted aria-label="Camera preview" style={{ width: "100%", maxWidth: 420, borderRadius: 12 }} />}
    <p><button className="secondary" onClick={() => { setErr(""); setOn(!on); }}>{on ? "Stop camera" : "Scan with camera"}</button></p>{err && <Msg kind="warn">{err}</Msg>}</div>;
}
