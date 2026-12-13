import { useEffect, useState, type ReactNode } from "react";
import { NET } from "./config";

export function useHash(): string {
  const [h, setH] = useState(location.hash.slice(1) || "/");
  useEffect(() => { const f = () => { setH(location.hash.slice(1) || "/"); window.scrollTo(0, 0); }; addEventListener("hashchange", f); return () => removeEventListener("hashchange", f); }, []);
  return h;
}
export function useAsync<T>(f: () => Promise<T>, deps: unknown[]): { data?: T; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T>(); const [loading, setLoading] = useState(true); const [n, setN] = useState(0);
  useEffect(() => { let live = true; setLoading(true); f().then((d) => { if (live) { setData(d); setLoading(false); } }, () => { if (live) setLoading(false); }); return () => { live = false; }; /* eslint-disable-next-line */ }, [...deps, n]);
  return { data, loading, reload: () => setN((x) => x + 1) };
}
export function useOnline(): boolean {
  const [on, setOn] = useState(navigator.onLine);
  useEffect(() => { const a = () => setOn(true), b = () => setOn(false); addEventListener("online", a); addEventListener("offline", b); return () => { removeEventListener("online", a); removeEventListener("offline", b); }; }, []);
  return on;
}
export const Status = ({ kind, children }: { kind: "ok" | "warn" | "bad"; children: ReactNode }) => (
  <span className={`status s-${kind}`}><span aria-hidden="true">{kind === "ok" ? "✔" : kind === "warn" ? "▲" : "✖"}</span>{children}</span>
);
export const Msg = ({ kind, children }: { kind: "ok" | "warn" | "bad" | ""; children: ReactNode }) => <div className={`msg ${kind}`} role={kind === "bad" ? "alert" : "status"}>{children}</div>;
export function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="secondary" onClick={() => { navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}>{done ? "Copied" : label}</button>;
}
export function download(name: string, text: string, type = "application/json") {
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export const gnot = (ugnot: bigint | string) => { const v = BigInt(ugnot); const f = (v % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, ""); return `${v / 1_000_000n}${f ? "." + f : ""} GNOT`; };
export const NetBadge = () => <span className={`net ${NET.test ? "test" : "live"}`} title={`chain id ${NET.chainId}`}>{NET.test ? "TEST · " : ""}{NET.label}</span>;
/** Builds a documented gnokey command for an operator (sponsor/relay/provider). Values are quoted; nothing secret is included except a bearer secret in provider Redeem (shown with a warning). */
export function gnokeyCall(fn: string, args: (string | number | bigint)[], opts: { send?: bigint; pkg?: string; key?: string } = {}): string {
  const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
  const parts = ["gnokey maketx call", `-pkgpath ${opts.pkg ?? "<kernel path>"}`, `-func ${fn}`, ...args.map((a) => `-args ${q(String(a))}`),
    ...(opts.send ? [`-send ${opts.send}ugnot`] : []), "-gas-fee 1000000ugnot -gas-wanted 100000000 -broadcast", `-chainid ${NET.chainId}`, `-remote ${NET.rpc}`, opts.key ?? "<your-key-name>"];
  return parts.join(" \\\n  ");
}
