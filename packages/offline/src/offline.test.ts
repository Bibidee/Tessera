import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { encodeAccept, toHex, voucherCommitment } from "@tessera/codec";
import { verifyBytes } from "@tessera/identity";
import { COPY, openTerminalDb, Terminal, type CachedReservation, type TerminalConfig } from "./terminal.ts";
import { encodeVoucher, parseVoucher, QR_PREFIX, type Voucher } from "./voucher.ts";

const CHAIN = "dev", KERNEL = "gno.land/r/tessera/kernel/v1";
const cfg: TerminalConfig = { chainId: CHAIN, kernelPath: KERNEL, providerId: "cafe-a", terminalId: "term-1", keyVersion: 1, maxCacheAgeSec: 3600, clockSkewSec: 60 };
const T0 = 1_000_000;

async function fixture(over: Partial<Voucher> = {}) {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const v: Voucher = { chainId: CHAIN, kernelPath: KERNEL, reservationId: "r-aaaaaaaaaaaaaaaaaaaaaaaa", entitlementId: "campus-1.u1", programmeId: "campus-1",
    providerId: "cafe-a", terminalId: "term-1", ref: "ref-1", secretHex: toHex(secret), ...over };
  const commitmentHex = await voucherCommitment({ chainId: v.chainId, kernelPath: v.kernelPath, programmeId: v.programmeId, entitlementId: v.entitlementId,
    providerId: v.providerId, terminalId: v.terminalId, reservationRef: v.ref, secret: secret });
  const row: CachedReservation = { reservationId: "r-aaaaaaaaaaaaaaaaaaaaaaaa", entitlementId: "campus-1.u1", programmeId: "campus-1", providerId: "cafe-a", terminalId: "term-1",
    keyVersion: 1, commitmentHex, amountUgnot: "2500000", acceptBy: T0 + 86400, settleBy: T0 + 2 * 86400, status: "RESERVED" };
  return { v, row, qr: await encodeVoucher(v) };
}
async function setup(name: string, clock: { t: number }, factory?: IDBFactory) {
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const db = await openTerminalDb(name, factory);
  const term = new Terminal(db, cfg, kp.privateKey, () => clock.t);
  const pub = toHex(new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey)));
  return { db, term, pub, kp };
}
const sync = (t: Terminal, rows: CachedReservation[], chainTime = T0) => t.applySync({ chainId: CHAIN, kernelPath: KERNEL, chainTimeAtSync: chainTime, chainHeight: 10 }, rows);

describe("voucher QR format", () => {
  it("round-trips and has no URL form", async () => {
    const { v, qr } = await fixture();
    expect(qr.startsWith(QR_PREFIX)).toBe(true);
    expect(qr).not.toMatch(/https?:/);
    const r = await parseVoucher(qr);
    expect(r).toEqual({ ok: true, voucher: v });
  });
  it("rejects malformed, tampered, trailing, oversize, URL and unsupported input", async () => {
    const { qr } = await fixture();
    expect((await parseVoucher("https://evil.example/x")).ok).toBe(false);
    expect((await parseVoucher("javascript:alert(1)")).ok).toBe(false);
    expect(await parseVoucher("tessera:v2:abc.00000000")).toEqual({ ok: false, reason: "UNSUPPORTED" });
    expect(await parseVoucher(qr.slice(0, -2) + "00")).toEqual({ ok: false, reason: "MALFORMED" }); // bad checksum
    expect(await parseVoucher(qr.replace(/.{3}\./, "AAA."))).toMatchObject({ ok: false });
    expect(await parseVoucher("x".repeat(701))).toEqual({ ok: false, reason: "OVERSIZE" });
    expect(await parseVoucher("")).toMatchObject({ ok: false });
  });
});

describe("terminal acceptance (O-04..O-07)", () => {
  it("valid voucher: signed receipt + consumed marker in one commit; receipt verifies against the terminal key", async () => {
    const clock = { t: T0 + 10 };
    const { term, pub } = await setup("t1", clock);
    const { row, qr } = await fixture();
    await sync(term, [row]);
    const s = await term.scan(qr);
    expect(s.ok).toBe(true);
    const a = await term.accept(qr);
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    const msg = encodeAccept({ chainId: CHAIN, kernelPath: KERNEL, reservationId: row.reservationId, commitmentHex: row.commitmentHex, terminalId: "term-1", keyVersion: 1n,
      providerId: "cafe-a", amount: 2_500_000n, acceptBy: BigInt(row.acceptBy), settleBy: BigInt(row.settleBy), acceptedLocal: BigInt(a.accepted.acceptedLocal), acceptNonceHex: a.accepted.acceptNonceHex });
    expect(await verifyBytes(pub, msg, a.accepted.sigHex)).toBe(true);
    const st = await term.status();
    expect(st.queue).toHaveLength(1);
    expect(st.queue[0]!.status).toBe("pending");
    expect(st.queue[0]!.ref).toBe("ref-1");
    expect(st.queue[0]!.secretHex).toMatch(/^[0-9a-f]{64}$/); // retained locally for Redeem
  });

  it("duplicate scan is refused, also after a restart (database reopened) and after a new sync", async () => {
    const factory = new IDBFactory();
    const clock = { t: T0 + 10 };
    const a = await setup("dup", clock, factory);
    const { row, qr } = await fixture();
    await sync(a.term, [row]);
    expect((await a.term.accept(qr)).ok).toBe(true);
    expect(await a.term.accept(qr)).toEqual({ ok: false, reason: "DUPLICATE" });
    a.db.close();
    const b = new Terminal(await openTerminalDb("dup", factory), cfg, a.kp.privateKey, () => clock.t); // "restart"
    expect(await b.accept(qr)).toEqual({ ok: false, reason: "DUPLICATE" });
    await sync(b, [row]); // sync must not clear consumed state
    expect(await b.scan(qr)).toEqual({ ok: false, reason: "DUPLICATE" });
    expect((await b.status()).queue).toHaveLength(1);
  });

  it("double tap / two tabs racing: exactly one acceptance and one outbox item", async () => {
    const factory = new IDBFactory();
    const clock = { t: T0 + 10 };
    const a = await setup("race", clock, factory);
    const tabB = new Terminal(await openTerminalDb("race", factory), cfg, a.kp.privateKey, () => clock.t);
    const { row, qr } = await fixture();
    await sync(a.term, [row]);
    const results = await Promise.all([a.term.accept(qr), a.term.accept(qr), tabB.accept(qr), a.term.accept(qr)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.reason === "DUPLICATE")).toBe(true);
    expect((await a.term.status()).queue).toHaveLength(1);
  });

  it("refusals: not synced, wrong terminal/provider, bad commitment, wrong network, expired A, stale cache, suspect clock", async () => {
    const clock = { t: T0 + 10 };
    const { term } = await setup("ref", clock);
    const { row, qr } = await fixture();
    expect(await term.scan(qr)).toEqual({ ok: false, reason: "NOT_SYNCED" });
    await sync(term, [row]);

    const other = await fixture({ terminalId: "term-9" });
    await sync(term, [{ ...other.row, terminalId: "term-9", reservationId: "r-bbbbbbbbbbbbbbbbbbbbbbbb" }]);
    expect(await term.scan(await encodeVoucher({ ...other.v, reservationId: "r-bbbbbbbbbbbbbbbbbbbbbbbb" }))).toEqual({ ok: false, reason: "WRONG_TERMINAL" });

    const forged = await encodeVoucher({ ...(await fixture()).v }); // right ids, different secret
    expect(await term.scan(forged)).toEqual({ ok: false, reason: "INVALID_COMMITMENT" });

    expect(await term.scan(await encodeVoucher({ ...(await fixture({ chainId: "gnoland-1" })).v }))).toEqual({ ok: false, reason: "WRONG_NETWORK" });

    clock.t = T0 + 10 + 3601;
    expect(await term.scan(qr)).toEqual({ ok: false, reason: "STALE_CACHE" });
    clock.t = T0 - 100; // clock moved backwards beyond the 60s tolerance
    await expect(term.scan(qr)).resolves.toEqual({ ok: false, reason: "CLOCK_SUSPECT" });
    clock.t = T0 + 86400 + 10;
    await sync(term, [row]); // fresh cache but past A
    expect(await term.scan(qr)).toEqual({ ok: false, reason: "EXPIRED" });
    expect(COPY.EXPIRED).toMatch(/Do not provide the service/);
  });

  it("storage failure never reports acceptance and leaves nothing consumed", async () => {
    const clock = { t: T0 + 10 };
    const { term, db } = await setup("fail", clock);
    const { row, qr } = await fixture();
    await sync(term, [row]);
    // scan passes, then the database becomes unavailable before commit
    const orig = db.transaction.bind(db);
    let n = 0;
    (db as any).transaction = (...a: any[]) => { if (++n >= 2 && a[1] === "readwrite") throw new DOMException("quota", "QuotaExceededError"); return (orig as any)(...a); };
    const r = await term.accept(qr);
    expect(r).toEqual({ ok: false, reason: "STORAGE_FAILURE" });
    (db as any).transaction = orig;
    expect((await term.status()).queue).toHaveLength(0);
    expect((await term.scan(qr)).ok).toBe(true); // not consumed => operator may retry after resolving
  });

  it("sync from a different network is refused", async () => {
    const { term } = await setup("net", { t: T0 });
    await expect(term.applySync({ chainId: "gnoland-1", kernelPath: KERNEL, chainTimeAtSync: T0, chainHeight: 1 }, [])).rejects.toThrow("WRONG_NETWORK");
  });
});
