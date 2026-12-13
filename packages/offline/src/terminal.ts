/**
 * Offline provider terminal core. All "accepted locally" claims depend on ONE IndexedDB readwrite transaction
 * that atomically writes the consumption marker and the outbox receipt. The local clock is an untrusted device assertion.
 */
import { encodeAccept, fromHex, toHex, voucherCommitment } from "@tessera/codec";
import { parseVoucher } from "./voucher.ts";

export interface CachedReservation {
  reservationId: string; entitlementId: string; programmeId: string; providerId: string; terminalId: string; keyVersion: number;
  commitmentHex: string; amountUgnot: string; acceptBy: number; settleBy: number; status: "RESERVED";
}
export interface SyncMeta {
  chainId: string; kernelPath: string; syncedAtLocal: number; chainTimeAtSync: number; chainHeight: number; highWaterLocal: number;
}
export interface OutboxItem {
  reservationId: string; commitmentHex: string; acceptedLocal: number; acceptNonceHex: string; sigHex: string;
  /** Needed for Redeem. Local-only bearer material: never log, export only inside an encrypted bundle. */
  ref: string; secretHex: string;
  status: "pending" | "submitted" | "unknown" | "confirmed" | "expired" | "conflict"; queueRef: string;
}

export type Refusal =
  | "MALFORMED" | "UNSUPPORTED" | "OVERSIZE" | "WRONG_NETWORK" | "NOT_SYNCED" | "WRONG_TERMINAL" | "INVALID_COMMITMENT"
  | "DUPLICATE" | "EXPIRED" | "STALE_CACHE" | "CLOCK_SUSPECT" | "STORAGE_FAILURE";

export type ScanResult =
  | { ok: true; reservation: CachedReservation }
  | { ok: false; reason: Refusal };
export type AcceptResult =
  | { ok: true; accepted: OutboxItem }
  | { ok: false; reason: Refusal };

export const COPY: Record<Refusal | "ACCEPTED", string> = {
  MALFORMED: "This code is not a valid TESSERA voucher.",
  UNSUPPORTED: "This voucher uses a format this terminal does not support. Do not provide the service.",
  OVERSIZE: "This code is too large to be a voucher.",
  WRONG_NETWORK: "This voucher is for a different network or kernel. Do not provide the service.",
  NOT_SYNCED: "This terminal has not synchronized this reservation. Connect before accepting it.",
  WRONG_TERMINAL: "This reservation is assigned to a different terminal. Ask the beneficiary to use that provider or an unreserved benefit.",
  INVALID_COMMITMENT: "This voucher does not match the reservation. Do not provide the service.",
  DUPLICATE: "Already accepted on this terminal. Do not provide the service again.",
  EXPIRED: "The acceptance deadline has passed. Do not provide the service.",
  STALE_CACHE: "Cannot safely accept this voucher offline. Reconnect to refresh the reservation.",
  CLOCK_SUSPECT: "This device's clock looks wrong. Fix the clock and reconnect before accepting.",
  STORAGE_FAILURE: "Acceptance could not be saved. Do not treat it as recorded; check the queue and resolve before continuing.",
  ACCEPTED: "Accepted locally. No blockchain payment yet.",
};

export interface TerminalConfig {
  chainId: string; kernelPath: string; providerId: string; terminalId: string; keyVersion: number;
  maxCacheAgeSec: number; // conservative offline cache age
  clockSkewSec: number;   // tolerated backwards/forwards drift versus last chain-confirmed time
}

const DB_VERSION = 1;
const STORES = ["reservations", "consumption", "outbox", "meta"] as const;

export function openTerminalDb(name: string, factory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const rq = factory.open(name, DB_VERSION);
    rq.onupgradeneeded = () => {
      const db = rq.result;
      db.createObjectStore("reservations", { keyPath: "reservationId" });
      db.createObjectStore("consumption", { keyPath: "reservationId" });
      db.createObjectStore("outbox", { keyPath: "reservationId" });
      db.createObjectStore("meta");
    };
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error);
  });
}

const p = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export class Terminal {
  constructor(private db: IDBDatabase, private cfg: TerminalConfig, private signKey: CryptoKey, private clock: () => number = () => Math.floor(Date.now() / 1000)) {}

  /** Merge a verified snapshot by stable id; NEVER touches consumption/outbox (consumed state must survive syncs). */
  async applySync(meta: Omit<SyncMeta, "highWaterLocal" | "syncedAtLocal">, rows: CachedReservation[]): Promise<void> {
    if (meta.chainId !== this.cfg.chainId || meta.kernelPath !== this.cfg.kernelPath) throw new Error("WRONG_NETWORK");
    const tx = this.db.transaction(["reservations", "meta"], "readwrite");
    const done = new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onabort = () => rej(tx.error); });
    for (const r of rows) tx.objectStore("reservations").put(r);
    const prev = (await p(tx.objectStore("meta").get("sync"))) as SyncMeta | undefined;
    const now = this.clock();
    tx.objectStore("meta").put({ ...meta, syncedAtLocal: now, highWaterLocal: Math.max(now, prev?.highWaterLocal ?? 0) } satisfies SyncMeta, "sync");
    await done;
  }

  async status() {
    const tx = this.db.transaction(["reservations", "outbox", "meta"], "readonly");
    const [meta, res, out] = await Promise.all([p(tx.objectStore("meta").get("sync")), p(tx.objectStore("reservations").count()), p(tx.objectStore("outbox").getAll())]);
    return { meta: meta as SyncMeta | undefined, cachedReservations: res, queue: out as OutboxItem[] };
  }

  /** Read-only validation. Does not consume anything. */
  async scan(input: string): Promise<ScanResult> {
    const parsed = await parseVoucher(input);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    const v = parsed.voucher;
    if (v.chainId !== this.cfg.chainId || v.kernelPath !== this.cfg.kernelPath) return { ok: false, reason: "WRONG_NETWORK" };
    const tx = this.db.transaction(["reservations", "consumption", "meta"], "readonly");
    const [r, used, meta] = await Promise.all([
      p(tx.objectStore("reservations").get(v.reservationId)), p(tx.objectStore("consumption").get(v.reservationId)), p(tx.objectStore("meta").get("sync")),
    ]) as [CachedReservation | undefined, unknown, SyncMeta | undefined];
    if (used) return { ok: false, reason: "DUPLICATE" };
    if (!r || !meta) return { ok: false, reason: "NOT_SYNCED" };
    if (r.providerId !== this.cfg.providerId || r.terminalId !== this.cfg.terminalId || r.keyVersion !== this.cfg.keyVersion
        || v.providerId !== r.providerId || v.terminalId !== r.terminalId) return { ok: false, reason: "WRONG_TERMINAL" };
    const c = await voucherCommitment({ chainId: v.chainId, kernelPath: v.kernelPath, programmeId: v.programmeId, entitlementId: v.entitlementId,
      providerId: v.providerId, terminalId: v.terminalId, reservationRef: v.ref, secret: fromHex(v.secretHex, 32) });
    if (c !== r.commitmentHex || v.entitlementId !== r.entitlementId || v.programmeId !== r.programmeId) return { ok: false, reason: "INVALID_COMMITMENT" };
    const now = this.clock();
    // clock sanity: never earlier than the last time this device saw, nor earlier than chain time at sync (minus skew)
    if (now + this.cfg.clockSkewSec < meta.highWaterLocal || now + this.cfg.clockSkewSec < meta.chainTimeAtSync) return { ok: false, reason: "CLOCK_SUSPECT" };
    if (now - meta.syncedAtLocal > this.cfg.maxCacheAgeSec) return { ok: false, reason: "STALE_CACHE" };
    if (now >= r.acceptBy) return { ok: false, reason: "EXPIRED" };
    return { ok: true, reservation: r };
  }

  /** Operator confirmed delivery. Re-validates, signs, then commits consumption+outbox in ONE transaction. */
  async accept(input: string): Promise<AcceptResult> {
    const s = await this.scan(input);
    if (!s.ok) return s;
    const parsed = (await parseVoucher(input)) as { ok: true; voucher: import("./voucher.ts").Voucher };
    const r = s.reservation;
    const acceptedLocal = this.clock();
    const nonce = toHex(crypto.getRandomValues(new Uint8Array(8)));
    const msg = encodeAccept({ chainId: this.cfg.chainId, kernelPath: this.cfg.kernelPath, reservationId: r.reservationId, commitmentHex: r.commitmentHex,
      terminalId: r.terminalId, keyVersion: BigInt(r.keyVersion), providerId: r.providerId, amount: BigInt(r.amountUgnot), acceptBy: BigInt(r.acceptBy),
      settleBy: BigInt(r.settleBy), acceptedLocal: BigInt(acceptedLocal), acceptNonceHex: nonce });
    const sig = toHex(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, this.signKey, msg as unknown as BufferSource)));
    const item: OutboxItem = { reservationId: r.reservationId, commitmentHex: r.commitmentHex, acceptedLocal, acceptNonceHex: nonce, sigHex: sig,
      ref: parsed.voucher.ref, secretHex: parsed.voucher.secretHex, status: "pending", queueRef: "q-" + r.reservationId.slice(2, 10) };
    try {
      await new Promise<void>((res, rej) => {
        const tx = this.db.transaction(["consumption", "outbox", "meta"], "readwrite");
        tx.oncomplete = () => res();
        tx.onabort = () => rej(tx.error ?? new Error("abort"));
        tx.onerror = () => { /* surfaced via onabort */ };
        // add() fails with ConstraintError if consumed already (double-tap / second tab) and aborts the whole transaction
        tx.objectStore("consumption").add({ reservationId: r.reservationId, at: acceptedLocal });
        tx.objectStore("outbox").add(item);
        const m = tx.objectStore("meta").get("sync");
        m.onsuccess = () => { const cur = m.result as SyncMeta; tx.objectStore("meta").put({ ...cur, highWaterLocal: Math.max(cur.highWaterLocal, acceptedLocal) }, "sync"); };
      });
    } catch (e) {
      const name = (e as DOMException)?.name;
      return { ok: false, reason: name === "ConstraintError" ? "DUPLICATE" : "STORAGE_FAILURE" };
    }
    return { ok: true, accepted: item };
  }

  async setOutboxStatus(reservationId: string, status: OutboxItem["status"]): Promise<void> {
    const tx = this.db.transaction(["outbox"], "readwrite");
    const cur = (await p(tx.objectStore("outbox").get(reservationId))) as OutboxItem | undefined;
    if (!cur) throw new Error("NOT_FOUND");
    tx.objectStore("outbox").put({ ...cur, status });
    await new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onabort = () => rej(tx.error); });
  }
}
void STORES;
