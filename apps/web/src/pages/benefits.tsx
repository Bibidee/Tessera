import { useState } from "react";
import QRCode from "qrcode";
import { encodeReserveAuth, toHex, voucherCommitment, sha256Hex } from "@tessera/codec";
import { signBytes } from "@tessera/identity";
import { encodeVoucher } from "@tessera/offline";
import { NET, KERNEL_PATH } from "../config";
import { kernelQuery, isId, status, when } from "../chain";
import { loadIdentity, voucherGet, voucherPut } from "../store";
import { Msg, Status, useAsync, Copy, gnokeyCall, gnot } from "../ui";

interface StoredVoucher { reservationId: string; entitlementId: string; programmeId: string; providerId: string; terminalId: string; ref: string; secretHex: string; code: string; acceptBy: number; settleBy: number }

export function BenefitsPage({ reserveFor }: { reserveFor?: string }) {
  const { data: id } = useAsync(() => loadIdentity(), []);
  const [prog, setProg] = useState(""); const { data: ents, reload } = useAsync(async () => {
    if (!id || !isId(prog)) return null;
    const v = await kernelQuery("ActiveVersion", prog); if (!v.ok) return { err: v.message } as const;
    const vcsv = await kernelQuery("VersionCSV", prog, v.value); if (!vcsv.ok) return { err: vcsv.message } as const;
    const cycle = vcsv.value.split(",")[2];
    const u = await kernelQuery("ClaimUnits", prog, cycle, id.subjectId);
    const units = u.ok && u.value ? u.value.split(",") : [];
    const rows = await Promise.all(units.map(async (e) => { const r = await kernelQuery("EntitlementCSV", e); return { id: e, csv: r.ok ? r.value : "" }; }));
    return { rows, providers: vcsv.value.split(",")[8].split("+"), acceptWindow: Number(vcsv.value.split(",")[6]), settleGrace: Number(vcsv.value.split(",")[7]), digest: vcsv.value.split(",")[10] } as const;
  }, [prog, id?.subjectId]);
  const [pick, setPick] = useState<string | null>(reserveFor ?? null);
  return <main><h1>My benefits</h1>
    {!id && <Msg kind="warn">No identity on this device. <a href="#/identity">Create or restore one</a>.</Msg>}
    <label htmlFor="pg">Programme id</label><input id="pg" value={prog} onChange={(e) => setProg(e.target.value.trim())} spellCheck={false} />
    {ents && "err" in ents && <Msg kind="bad">{ents.err}</Msg>}
    {ents && !("err" in ents) && (ents.rows.length === 0 ? <Msg kind="">No benefits vested for this programme yet. <a href={`#/claim/${prog}`}>Claim</a>.</Msg> :
      <ul style={{ listStyle: "none", padding: 0 }}>{ents.rows.map((r) => { const [st, amt, exp, ver, res] = r.csv.split(",");
        return <li key={r.id} className="card" style={{ marginBottom: 12 }}><p className="row"><strong className="mono">{r.id}</strong> <Status kind={st === "AVAILABLE" ? "ok" : st === "RESERVED" ? "warn" : "bad"}>{st}</Status></p>
          <p>{gnot(amt)} · expires {when(Number(exp))}</p>
          {st === "AVAILABLE" && <button onClick={() => setPick(r.id)}>Use this benefit</button>}
          {st === "RESERVED" && <ShowVoucher resId={res} />}
          {pick === r.id && st === "AVAILABLE" && id && <Reserve ent={r.id} prog={prog} ver={ver} amount={amt} expiry={Number(exp)} providers={ents.providers} aw={ents.acceptWindow} sg={ents.settleGrace} digest={ents.digest} id={id} onDone={() => { setPick(null); reload(); }} />}
        </li>; })}</ul>)}
  </main>;
}

function Reserve(p: { ent: string; prog: string; ver: string; amount: string; expiry: number; providers: string[]; aw: number; sg: number; digest: string; id: NonNullable<Awaited<ReturnType<typeof loadIdentity>>>; onDone: () => void }) {
  const [prov, setProv] = useState(p.providers[0] ?? ""); const [term, setTerm] = useState(""); const [msg, setMsg] = useState<string | null>(null); const [cmd, setCmd] = useState("");
  async function go() {
    setMsg(null);
    try {
      if (!isId(prov) || !isId(term)) return setMsg("Enter the provider id and the terminal id shown on the provider's terminal.");
      const t = await kernelQuery("TerminalCSV", prov, term); if (!t.ok || !t.value) return setMsg("That terminal is not registered for this provider.");
      const [kv, active] = t.value.split(","); if (active !== "true") return setMsg("That terminal is not active.");
      const st = await status(); if (!st.ok) return setMsg(st.message);
      const A = Math.min(st.blockTime + p.aw, p.expiry), S = A + p.sg;
      const secret = crypto.getRandomValues(new Uint8Array(32)); const ref = "v-" + toHex(crypto.getRandomValues(new Uint8Array(6)));
      const commitmentHex = await voucherCommitment({ chainId: NET.chainId, kernelPath: KERNEL_PATH!, programmeId: p.prog, entitlementId: p.ent, providerId: prov, terminalId: term, reservationRef: ref, secret });
      const nonceHex = toHex(crypto.getRandomValues(new Uint8Array(16))); const expiresAt = st.blockTime + 6 * 3600;
      const sigHex = await signBytes(p.id, encodeReserveAuth({ chainId: NET.chainId, kernelPath: KERNEL_PATH!, entitlementId: p.ent, originalVersion: p.ver, subjectId: p.id.subjectId, providerId: prov, terminalId: term,
        terminalKeyVersion: BigInt(kv), amountUgnot: BigInt(p.amount), acceptBy: BigInt(A), settleBy: BigInt(S), commitmentHex, termsDigest: p.digest, nonceHex, expiresAt: BigInt(expiresAt) }));
      const rq = await kernelQuery("ReserveID", p.ent, commitmentHex); if (!rq.ok) return setMsg(rq.message);
      // Secret is stored locally BEFORE the request leaves this device; it never goes on chain or in the request.
      const code = await encodeVoucher({ chainId: NET.chainId, kernelPath: KERNEL_PATH!, reservationId: rq.value, entitlementId: p.ent, programmeId: p.prog, providerId: prov, terminalId: term, ref, secretHex: toHex(secret) });
      await voucherPut(rq.value, { reservationId: rq.value, entitlementId: p.ent, programmeId: p.prog, providerId: prov, terminalId: term, ref, secretHex: toHex(secret), code, acceptBy: A, settleBy: S } satisfies StoredVoucher);
      setCmd(gnokeyCall("Reserve", [p.ent, prov, term, commitmentHex, nonceHex, kv, A, S, expiresAt, sigHex], { pkg: KERNEL_PATH ?? undefined }));
      setMsg("Reservation signed. A relay must submit it; then your voucher appears here.");
    } catch (e) { setMsg((e as Error).message); }
  }
  void sha256Hex;
  return <div style={{ marginTop: 12 }}><h3>Choose a provider</h3>
    <label htmlFor="pv">Provider</label><select id="pv" value={prov} onChange={(e) => setProv(e.target.value)}>{p.providers.map((x) => <option key={x}>{x}</option>)}</select>
    <label htmlFor="tm">Terminal id (shown by the provider)</label><input id="tm" value={term} onChange={(e) => setTerm(e.target.value.trim())} />
    <p className="row"><button onClick={go}>Reserve</button><button className="secondary" onClick={p.onDone}>Cancel</button></p>
    {msg && <Msg kind="">{msg}</Msg>}
    {cmd && <><p className="small muted">Give this to a relay (the relay pays; you do not):</p><pre className="mono card" style={{ whiteSpace: "pre-wrap" }}>{cmd}</pre><Copy text={cmd} label="Copy relay command" /></>}
  </div>;
}

function ShowVoucher({ resId }: { resId: string }) {
  const { data } = useAsync(async () => {
    const v = await voucherGet<StoredVoucher>(resId); if (!v) return { missing: true } as const;
    const qr = await QRCode.toDataURL(v.code, { errorCorrectionLevel: "M", margin: 1, scale: 8 });
    return { v, qr } as const;
  }, [resId]);
  if (!data) return <p role="status">Preparing voucher…</p>;
  if ("missing" in data) return <Msg kind="bad">This reservation was made on another device or the voucher secret is not stored here. Restore from your backup device; the secret cannot be recovered from the chain.</Msg>;
  return <div className="card"><h3 style={{ marginTop: 0 }}>Show this to {data.v.providerId}</h3>
    <div className="qr"><img src={data.qr} alt="Voucher QR code" /></div>
    <p className="small">Use before {when(data.v.acceptBy)}. Works with no internet at the provider.</p>
    <details><summary>Manual code</summary><p className="mono">{data.v.code}</p><Copy text={data.v.code} label="Copy code" /></details>
    <p className="small muted">This code is a bearer secret. Whoever holds it can use the benefit at this provider only. <button className="secondary" onClick={() => print()}>Print</button></p></div>;
}
