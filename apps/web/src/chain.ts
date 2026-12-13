/** Read-only chain client. Every result carries chain id, observation time and freshness; wrong chain => error, never data. */
import { NET } from "./config";

export type Fresh<T> = { ok: true; value: T; chainId: string; height: number; blockTime: number; observedAt: number; stale: boolean }
  | { ok: false; code: "RPC_UNAVAILABLE" | "WRONG_NETWORK" | "NOT_DEPLOYED" | "QUERY_FAILED"; message: string };
const STALE_AFTER_SEC = 120;

async function rpc(path: string): Promise<any> {
  const r = await fetch(NET.rpc.replace(/\/$/, "") + path, { signal: AbortSignal.timeout(12000) });
  return r.json();
}
export async function status(): Promise<Fresh<{ network: string }>> {
  if (!NET.kernelPath) return { ok: false, code: "NOT_DEPLOYED", message: `TESSERA is not deployed on ${NET.label}. Nothing to read.` };
  try {
    const s = (await rpc("/status")).result;
    if (s.node_info.network !== NET.chainId) return { ok: false, code: "WRONG_NETWORK", message: `RPC reports chain "${s.node_info.network}" but this app is configured for "${NET.chainId}". Refusing to continue.` };
    const blockTime = Math.floor(new Date(s.sync_info.latest_block_time).getTime() / 1000);
    const observedAt = Math.floor(Date.now() / 1000);
    return { ok: true, value: { network: s.node_info.network }, chainId: s.node_info.network, height: Number(s.sync_info.latest_block_height), blockTime, observedAt, stale: observedAt - blockTime > STALE_AFTER_SEC };
  } catch (e) {
    return { ok: false, code: "RPC_UNAVAILABLE", message: `Cannot reach the ${NET.label} node (${(e as Error).message}).` };
  }
}
async function abci(path: string, data: string): Promise<string> {
  const u = `/abci_query?path=${encodeURIComponent(JSON.stringify(path))}&data=0x${[...new TextEncoder().encode(data)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  const r = (await rpc(u)).result?.response;
  if (!r || r.ResponseBase?.Error) throw new Error("query failed");
  return new TextDecoder().decode(Uint8Array.from(atob(r.ResponseBase.Data ?? ""), (c) => c.charCodeAt(0)));
}
const SAFE_ID = /^[a-z0-9._-]{1,64}$/;
const SAFE_ARG = /^[A-Za-z0-9._,+:|-]{0,200}$/;
/** qeval of a fixed function with validated primitive string arguments only (no caller-supplied expressions). */
export async function kernelQuery(fn: string, ...args: (string | number)[]): Promise<Fresh<string>> {
  const st = await status();
  if (!st.ok) return st;
  if (!/^[A-Z][A-Za-z0-9]*$/.test(fn) || args.some((a) => typeof a === "number" ? !Number.isSafeInteger(a) : !SAFE_ARG.test(a))) return { ok: false, code: "QUERY_FAILED", message: "Invalid query argument." };
  try {
    const out = await abci("vm/qeval", `${NET.kernelPath}.${fn}(${args.map((a) => (typeof a === "number" ? String(a) : JSON.stringify(a))).join(",")})`);
    const m = /\("((?:[^"\\]|\\.)*)" string\)/s.exec(out);
    return { ...st, value: m ? JSON.parse(`"${m[1]}"`) : out };
  } catch {
    return { ok: false, code: "QUERY_FAILED", message: "The kernel did not answer this query (unknown id, or not deployed)." };
  }
}
export async function kernelRender(path: string): Promise<Fresh<string>> {
  const st = await status();
  if (!st.ok) return st;
  if (path && !/^[a-z]\/[a-z0-9._-]{1,64}$/.test(path)) return { ok: false, code: "QUERY_FAILED", message: "Invalid path." };
  try { return { ...st, value: await abci("vm/qrender", `${NET.kernelPath}:${path}`) }; }
  catch { return { ok: false, code: "QUERY_FAILED", message: "Render failed." }; }
}
export const isId = (s: string) => SAFE_ID.test(s);
export const when = (t: number) => new Date(t * 1000).toLocaleString() + " (" + new Date(t * 1000).toISOString().replace(".000Z", "Z") + ")";
