export type NetName = "local" | "onyx" | "mainnet";
export interface NetConfig { name: NetName; label: string; chainId: string; rpc: string; kernelPath: string | null; test: boolean }
const env = import.meta.env;
const NETS: Record<NetName, NetConfig> = {
  local: { name: "local", label: "Local test chain", chainId: "dev", rpc: env.VITE_RPC_URL ?? "http://127.0.0.1:26657", kernelPath: "gno.land/r/tessera/kernel/v1", test: true },
  // Paths stay null until a package is actually deployed AND verified live. The UI then says "not deployed" instead of inventing one.
  onyx: { name: "onyx", label: "Onyx testnet (test tokens)", chainId: "onyx-1", rpc: "https://rpc.onyx.testnets.gno.land:443", kernelPath: null, test: true },
  mainnet: { name: "mainnet", label: "Gno.land mainnet (real GNOT)", chainId: "gnoland-1", rpc: "https://rpc.gno.land:443", kernelPath: null, test: false },
};
const picked = (env.VITE_APP_NETWORK as NetName) in NETS ? (env.VITE_APP_NETWORK as NetName) : "local";
export const NET: NetConfig = NETS[picked];
export const KERNEL_PATH = NET.kernelPath;
export const STORAGE_NS = `tessera:${NET.chainId}:${NET.kernelPath ?? "none"}`; // isolates identities/queues per network
