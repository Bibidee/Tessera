/**
 * TESSERA canonical codec (TypeScript mirror of gno/p/tessera/codec/v1).
 * Field layout: u32-BE length-prefixed strings/bytes, u64-BE integers (<= int64 max).
 * No JSON, no floats. Amounts are bigint / decimal strings, never Number.
 */
export const MAX_INT64 = (1n << 63n) - 1n;
export const MAX_FIELD_LEN = 1024;
export const DOMAIN_AUTH = "TESSERA-AUTH-V1";
export const DOMAIN_VOUCHER = "TESSERA-VOUCHER-V1";
export const DOMAIN_ACCEPT = "TESSERA-ACCEPT-V1";

export const Action = { CLAIM: "CLAIM", RESERVE: "RESERVE" } as const;

const enc = new TextEncoder();

export class Writer {
  private parts: Uint8Array[] = [];
  constructor(domain: string) {
    this.str(domain);
  }
  private u32(n: number) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n, false);
    this.parts.push(b);
  }
  str(s: string): this {
    const b = enc.encode(s);
    if (b.length > MAX_FIELD_LEN) throw new Error("BAD_FIELD: string too long");
    this.u32(b.length);
    this.parts.push(b);
    return this;
  }
  bytes(p: Uint8Array): this {
    if (p.length > MAX_FIELD_LEN) throw new Error("BAD_FIELD: bytes too long");
    this.u32(p.length);
    this.parts.push(p);
    return this;
  }
  u64(n: bigint | number | string): this {
    const v = typeof n === "bigint" ? n : BigInt(n);
    if (v < 0n || v > MAX_INT64) throw new Error("BAD_FIELD: u64 out of range");
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, v, false);
    this.parts.push(b);
    return this;
  }
  out(): Uint8Array {
    const n = this.parts.reduce((a, p) => a + p.length, 0);
    const o = new Uint8Array(n);
    let i = 0;
    for (const p of this.parts) {
      o.set(p, i);
      i += p.length;
    }
    return o;
  }
}

export function toHex(p: Uint8Array): string {
  return Array.from(p, (b) => b.toString(16).padStart(2, "0")).join("");
}
export function fromHex(s: string, wantLen?: number): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/.test(s)) throw new Error("BAD_FIELD: hex must be lowercase even-length");
  if (wantLen !== undefined && s.length !== wantLen * 2) throw new Error("BAD_FIELD: hex length");
  const o = new Uint8Array(s.length / 2);
  for (let i = 0; i < o.length; i++) o[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return o;
}
export async function sha256Hex(p: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", p as BufferSource);
  return toHex(new Uint8Array(d));
}
/** Canonical identifier: 1..64 chars of [a-z0-9._-] */
export function isId(s: string): boolean {
  return /^[a-z0-9._-]{1,64}$/.test(s);
}

export interface ClaimAuth {
  chainId: string;
  kernelPath: string;
  programmeId: string;
  versionId: string;
  cycleId: string;
  subjectId: string;
  pubkeyHex: string; // 32 bytes
  termsDigest: string; // 32 bytes hex
  nonceHex: string; // 16..32 bytes hex
  expiresAt: bigint; // unix seconds, chain time
}

export function encodeClaimAuth(a: ClaimAuth): Uint8Array {
  for (const id of [a.programmeId, a.versionId, a.cycleId, a.subjectId]) if (!isId(id)) throw new Error("BAD_FIELD: id");
  return new Writer(DOMAIN_AUTH)
    .str(Action.CLAIM)
    .str(a.chainId)
    .str(a.kernelPath)
    .str(a.programmeId)
    .str(a.versionId)
    .str(a.cycleId)
    .str(a.subjectId)
    .bytes(fromHex(a.pubkeyHex, 32))
    .bytes(fromHex(a.termsDigest, 32))
    .bytes(fromHex(a.nonceHex))
    .u64(a.expiresAt)
    .out();
}

export interface ReserveAuth {
  chainId: string;
  kernelPath: string;
  entitlementId: string;
  originalVersion: string;
  subjectId: string;
  providerId: string;
  terminalId: string;
  terminalKeyVersion: bigint;
  amountUgnot: bigint;
  acceptBy: bigint; // A
  settleBy: bigint; // S
  commitmentHex: string; // 32 bytes
  termsDigest: string;
  nonceHex: string;
  expiresAt: bigint;
}

export function encodeReserveAuth(a: ReserveAuth): Uint8Array {
  for (const id of [a.entitlementId, a.originalVersion, a.subjectId, a.providerId, a.terminalId]) if (!isId(id)) throw new Error("BAD_FIELD: id");
  return new Writer(DOMAIN_AUTH)
    .str(Action.RESERVE)
    .str(a.chainId)
    .str(a.kernelPath)
    .str(a.entitlementId)
    .str(a.originalVersion)
    .str(a.subjectId)
    .str(a.providerId)
    .str(a.terminalId)
    .u64(a.terminalKeyVersion)
    .u64(a.amountUgnot)
    .u64(a.acceptBy)
    .u64(a.settleBy)
    .bytes(fromHex(a.commitmentHex, 32))
    .bytes(fromHex(a.termsDigest, 32))
    .bytes(fromHex(a.nonceHex))
    .u64(a.expiresAt)
    .out();
}

/** Voucher commitment = SHA256(domain, chain, kernel, programme, entitlement, provider, terminal, reservationRef, secret). */
export async function voucherCommitment(p: {
  chainId: string; kernelPath: string; programmeId: string; entitlementId: string;
  providerId: string; terminalId: string; reservationRef: string; secret: Uint8Array;
}): Promise<string> {
  const w = new Writer(DOMAIN_VOUCHER)
    .str(p.chainId).str(p.kernelPath).str(p.programmeId).str(p.entitlementId)
    .str(p.providerId).str(p.terminalId).str(p.reservationRef).bytes(p.secret);
  return sha256Hex(w.out());
}

/** Integer-safe GNOT parser: <= 6 decimals, returns ugnot bigint. */
export function parseGnot(s: string): bigint {
  const m = /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(s.trim());
  if (!m) throw new Error("BAD_AMOUNT");
  const whole = BigInt(m[1]!);
  const frac = BigInt((m[2] ?? "").padEnd(6, "0") || "0");
  const v = whole * 1_000_000n + frac;
  if (v > MAX_INT64) throw new Error("OVERFLOW");
  return v;
}
export function formatGnot(ugnot: bigint): string {
  const neg = ugnot < 0n;
  const a = neg ? -ugnot : ugnot;
  const whole = a / 1_000_000n;
  const frac = (a % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return (neg ? "-" : "") + whole.toString() + (frac ? "." + frac : "");
}

/** Funding planner (P-04): all integer. */
export function planFunding(principal: bigint, perUnit: bigint, unitsPerBeneficiary: bigint) {
  if (perUnit <= 0n || unitsPerBeneficiary <= 0n || principal < 0n) throw new Error("BAD_AMOUNT");
  const unitCapacity = principal / perUnit;
  const fullBeneficiaries = unitCapacity / unitsPerBeneficiary;
  const spareUnits = unitCapacity - fullBeneficiaries * unitsPerBeneficiary;
  const remainder = principal - unitCapacity * perUnit;
  const allocatable = fullBeneficiaries * unitsPerBeneficiary * perUnit;
  return { unitCapacity, fullBeneficiaries, spareUnits, remainder, allocatable, unallocatedAfterFull: principal - allocatable };
}

export const DOMAIN_TERMINAL = "TESSERA-TERMINAL-V1";
export const DOMAIN_TERMS = "TESSERA-TERMS-V1";

export async function subjectId(pub: Uint8Array): Promise<string> {
  if (pub.length !== 32) throw new Error("BAD_FIELD: pubkey length");
  return "s-" + (await sha256Hex(pub)).slice(0, 32);
}

export function encodeAccept(p: {
  chainId: string; kernelPath: string; reservationId: string; commitmentHex: string; terminalId: string;
  keyVersion: bigint; providerId: string; amount: bigint; acceptBy: bigint; settleBy: bigint;
  acceptedLocal: bigint; acceptNonceHex: string;
}): Uint8Array {
  return new Writer(DOMAIN_ACCEPT).str(p.chainId).str(p.kernelPath).str(p.reservationId)
    .bytes(fromHex(p.commitmentHex, 32)).str(p.terminalId).u64(p.keyVersion).str(p.providerId)
    .u64(p.amount).u64(p.acceptBy).u64(p.settleBy).u64(p.acceptedLocal).bytes(fromHex(p.acceptNonceHex)).out();
}

export function encodeTerminalPoP(p: { chainId: string; kernelPath: string; providerId: string; terminalId: string; keyVersion: bigint; pubkeyHex: string }): Uint8Array {
  return new Writer(DOMAIN_TERMINAL).str(p.chainId).str(p.kernelPath).str(p.providerId).str(p.terminalId)
    .u64(p.keyVersion).bytes(fromHex(p.pubkeyHex, 32)).out();
}

export async function termsDigest(t: {
  programme: string; version: string; reimb: bigint; unitsPerClaim: bigint; cycle: string; claimStart: bigint; claimEnd: bigint;
  entExpiry: bigint; acceptWindow: bigint; settleGrace: bigint; providersCsv: string; policy: string;
}): Promise<string> {
  return sha256Hex(new Writer(DOMAIN_TERMS).str(t.programme).str(t.version).u64(t.reimb).u64(t.unitsPerClaim).str(t.cycle)
    .u64(t.claimStart).u64(t.claimEnd).u64(t.entExpiry).u64(t.acceptWindow).u64(t.settleGrace).str(t.providersCsv).str(t.policy).out());
}
