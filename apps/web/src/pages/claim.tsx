import { useState } from "react";
import { encodeClaimAuth, toHex, parseGnot } from "@tessera/codec";
import { signBytes, verifyBytes } from "@tessera/identity";
import { NET, KERNEL_PATH } from "../config";
import { kernelQuery, isId, status } from "../chain";
import { loadIdentity } from "../store";
import { Msg, Status, useAsync, Copy, gnokeyCall, gnot } from "../ui";

export interface ClaimRequest { v: 1; kind: "claim"; chainId: string; kernelPath: string; programme: string; version: string; pubkeyHex: string; nonceHex: string; expiresAt: number; sigHex: string }

export function ClaimPage({ programme }: { programme?: string }) {
  const [prog, setProg] = useState(programme ?? "");
  const { data: id } = useAsync(() => loadIdentity(), []);
  const [out, setOut] = useState<ClaimRequest | null>(null); const [msg, setMsg] = useState<{ k: "ok" | "bad" | "warn"; t: string } | null>(null);
  const { data: info, reload } = useAsync(async () => {
    if (!id || !isId(prog)) return null;
    const [ver, elig] = await Promise.all([kernelQuery("ActiveVersion", prog), kernelQuery("EligibilityPreview", prog, id.subjectId)]);
    if (!ver.ok) return { err: ver.message } as const;
    const vcsv = await kernelQuery("VersionCSV", prog, ver.value);
    const cycle = vcsv.ok ? vcsv.value.split(",")[2] : "";
    const units = cycle ? await kernelQuery("ClaimUnits", prog, cycle, id.subjectId) : null;
    return { ver: ver.value, elig: elig.ok ? elig.value : "UNKNOWN", vcsv: vcsv.ok ? vcsv.value : "", units: units && units.ok ? units.value : "" } as const;
  }, [prog, id?.subjectId]);
  async function build() {
    if (!id || !info || "err" in info) return;
    try {
      const st = await status(); if (!st.ok) return setMsg({ k: "bad", t: st.message });
      const f = info.vcsv.split(","); const digest = f[10]; const cycle = f[2];
      const nonceHex = toHex(crypto.getRandomValues(new Uint8Array(16)));
      const expiresAt = st.blockTime + 6 * 3600;
      const sigHex = await signBytes(id, encodeClaimAuth({ chainId: NET.chainId, kernelPath: KERNEL_PATH!, programmeId: prog, versionId: info.ver, cycleId: cycle, subjectId: id.subjectId,
        pubkeyHex: id.publicKeyHex, termsDigest: digest, nonceHex, expiresAt: BigInt(expiresAt) }));
      setOut({ v: 1, kind: "claim", chainId: NET.chainId, kernelPath: KERNEL_PATH!, programme: prog, version: info.ver, pubkeyHex: id.publicKeyHex, nonceHex, expiresAt, sigHex });
      setMsg({ k: "ok", t: "Signed. Send this request to a sponsor relay. It expires in 6 hours and cannot be changed by anyone." });
    } catch (e) { setMsg({ k: "bad", t: (e as Error).message }); }
  }
  const ok = info && !("err" in info) && info.elig === "ELIGIBLE";
  return <main><h1>Claim a benefit</h1>
    {!id && <Msg kind="warn">You need an identity first. <a href="#/identity">Create one</a>.</Msg>}
    {id && !id.backedUpAt && <Msg kind="warn">Back up your identity before claiming, because losing it would lose the benefit. <a href="#/identity">Back up now</a>.</Msg>}
    <form onSubmit={(e) => { e.preventDefault(); reload(); }}><label htmlFor="pg">Programme id</label><input id="pg" value={prog} onChange={(e) => { setProg(e.target.value.trim()); setOut(null); }} spellCheck={false} /></form>
    {info && "err" in info && <Msg kind="bad">{info.err}</Msg>}
    {info && !("err" in info) && <div className="card"><p>Eligibility now: {info.elig === "ELIGIBLE" ? <Status kind="ok">Eligible</Status> : <Status kind="warn">Not yet ({info.elig.replaceAll("_", " ").toLowerCase()})</Status>}</p>
      <p className="small muted">This is a preview. The chain checks again when your claim is submitted.</p>
      {info.units && <p>You already hold: <span className="mono">{info.units}</span>. <a href="#/benefits">Use them</a>.</p>}</div>}
    {id && ok && !info!.units && <p><button disabled={!id.backedUpAt} onClick={build}>Sign my claim</button></p>}
    {msg && <Msg kind={msg.k}>{msg.t}</Msg>}
    {out && <div className="card"><h2 style={{ marginTop: 0 }}>Claim request</h2><textarea readOnly aria-label="Claim request" value={JSON.stringify(out)} onFocus={(e) => e.currentTarget.select()} /><p className="row"><Copy text={JSON.stringify(out)} label="Copy request" /></p>
      <p className="small muted">Contains no secret: your public key and a signature only.</p></div>}
  </main>;
}

export function SponsorPage() {
  const [txt, setTxt] = useState(""); const [res, setRes] = useState<{ ok: boolean; why: string; cmd?: string } | null>(null);
  const [amt, setAmt] = useState(""); const [fprog, setFprog] = useState("");
  async function check() {
    try {
      const r = JSON.parse(txt) as ClaimRequest;
      if (r.v !== 1 || r.kind !== "claim" || typeof r.programme !== "string" || !isId(r.programme) || !isId(r.version)) throw new Error("not a claim request");
      if (r.chainId !== NET.chainId || r.kernelPath !== KERNEL_PATH) return setRes({ ok: false, why: "This request is for a different network or kernel. Do not relay it." });
      const vcsv = await kernelQuery("VersionCSV", r.programme, r.version); if (!vcsv.ok) return setRes({ ok: false, why: vcsv.message });
      const f = vcsv.value.split(",");
      const { subjectId } = await import("@tessera/codec");
      const sub = await subjectId(Uint8Array.from(r.pubkeyHex.match(/../g)!.map((h) => parseInt(h, 16))));
      const good = await verifyBytes(r.pubkeyHex, encodeClaimAuth({ chainId: r.chainId, kernelPath: r.kernelPath, programmeId: r.programme, versionId: r.version, cycleId: f[2], subjectId: sub,
        pubkeyHex: r.pubkeyHex, termsDigest: f[10], nonceHex: r.nonceHex, expiresAt: BigInt(r.expiresAt) }), r.sigHex);
      if (!good) return setRes({ ok: false, why: "The signature does not match the current terms. Ask the beneficiary to sign again." });
      const elig = await kernelQuery("EligibilityPreview", r.programme, sub);
      const st = await status();
      if (st.ok && st.blockTime >= r.expiresAt) return setRes({ ok: false, why: "This request has expired." });
      setRes({ ok: true, why: `Signature valid for ${sub}. Eligibility preview: ${elig.ok ? elig.value : "unknown"}. You pay the fee; the beneficiary pays nothing.`,
        cmd: gnokeyCall("Claim", [r.programme, r.version, r.pubkeyHex, r.nonceHex, r.expiresAt, r.sigHex], { pkg: KERNEL_PATH ?? undefined }) });
    } catch (e) { setRes({ ok: false, why: "Could not read this request: " + (e as Error).message }); }
  }
  let fundCmd = ""; let fundErr = "";
  try { if (amt && isId(fprog)) { const u = parseGnot(amt); if (u <= 0n) throw new Error("amount must be positive"); fundCmd = gnokeyCall("Fund", [fprog], { send: u, pkg: KERNEL_PATH ?? undefined }); } } catch (e) { fundErr = (e as Error).message; }
  return <main><h1>Sponsor &amp; relay</h1>
    <p className="lede">You never take custody. A relay submits a beneficiary's signed claim and pays the fee. A sponsor funds a programme; unspent, unallocated money can be refunded, vested rights cannot.</p>
    <h2>Relay a claim</h2>
    <label htmlFor="req">Claim request from the beneficiary</label><textarea id="req" value={txt} onChange={(e) => { setTxt(e.target.value); setRes(null); }} />
    <p><button onClick={check} disabled={!txt.trim()}>Validate</button></p>
    {res && <Msg kind={res.ok ? "ok" : "bad"}>{res.why}</Msg>}
    {res?.cmd && <><pre className="mono card" style={{ whiteSpace: "pre-wrap" }}>{res.cmd}</pre><p><Copy text={res.cmd} label="Copy command" /></p><p className="small muted">Run it yourself with your own key. This page never sees your key.</p></>}
    <h2>Fund a programme</h2>
    <label htmlFor="fp">Programme id</label><input id="fp" value={fprog} onChange={(e) => setFprog(e.target.value.trim())} />
    <label htmlFor="fa">Amount in GNOT (up to 6 decimals)</label><input id="fa" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.trim())} />
    {fundErr && <Msg kind="bad">{fundErr}</Msg>}
    {fundCmd && <><p>This will send exactly {gnot(parseGnot(amt))} to the kernel for this programme.</p><pre className="mono card" style={{ whiteSpace: "pre-wrap" }}>{fundCmd}</pre><p><Copy text={fundCmd} label="Copy command" /></p></>}
  </main>;
}
