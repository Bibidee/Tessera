/**
 * Read-only verification (S-08). Usage: tsx verify-chain.ts <local|onyx|mainnet>
 * Fails CLOSED: unreachable RPC, wrong chain id, null/missing package, or broken invariant => non-zero exit, never a cached pass.
 */
import { readFileSync } from "node:fs";
const net = process.argv[2] ?? "";
const cfg = JSON.parse(readFileSync(new URL("../../networks.json", import.meta.url), "utf8"))[net];
if (!cfg) { console.error("unknown network", net); process.exit(2); }
const fail = (m: string): never => { console.error("FAIL", m); process.exit(1); };
const rpc = (cfg.rpc as string).replace(/\/$/, "");
async function q(path: string, data: string) {
  const u = `${rpc}/abci_query?path=${encodeURIComponent(JSON.stringify(path))}&data=0x${Buffer.from(data).toString("hex")}`;
  const r = (await fetch(u, { signal: AbortSignal.timeout(15000) }).then((x) => x.json())) as any;
  const resp = r.result?.response;
  if (!resp || resp.ResponseBase?.Error) throw new Error(JSON.stringify(resp?.ResponseBase?.Error ?? r).slice(0, 200));
  return Buffer.from(resp.ResponseBase.Data ?? "", "base64").toString();
}
(async () => {
  let st: any;
  try { st = await fetch(`${rpc}/status`, { signal: AbortSignal.timeout(15000) }).then((x) => x.json()); } catch (e) { return fail(`RPC unreachable (${net}): ${(e as Error).message}`); }
  const info = st.result.node_info, sync = st.result.sync_info;
  if (info.network !== cfg.chainId) return fail(`chain id ${info.network} != expected ${cfg.chainId}`);
  const age = (Date.now() - new Date(sync.latest_block_time).getTime()) / 1000;
  console.log(`chain ${info.network} height ${sync.latest_block_height} block age ${Math.round(age)}s`);
  if (net !== "local" && age > 120) return fail(`RPC stale: latest block is ${Math.round(age)}s old`);
  for (const k of ["kernelPath", "evidencePath", "versionsPath"]) if (!cfg[k]) return fail(`${k} is not configured for ${net}: package not deployed/verified`);
  for (const k of ["kernelPath", "evidencePath", "versionsPath"]) {
    let out: string;
    try { out = await q("vm/qrender", `${cfg[k]}:`); } catch (e) { return fail(`${cfg[k]} not live: ${(e as Error).message}`); }
    if (!out) return fail(`${cfg[k]} rendered nothing (inert/absent)`);
    console.log(`live: ${cfg[k]}`);
  }
  const idx = await q("vm/qrender", `${cfg.kernelPath}:`);
  for (const m of idx.matchAll(/\(:p\/([a-z0-9._-]+)\)/g)) {
    const page = await q("vm/qrender", `${cfg.kernelPath}:p/${m[1]}`);
    if (!page.includes("Invariant F = U+E+R+P+X: true")) return fail(`ledger invariant broken for ${m[1]}`);
    console.log(`invariant holds: ${m[1]}`);
  }
  console.log(`VERIFIED (${net}) at ${new Date().toISOString()}`);
})();
