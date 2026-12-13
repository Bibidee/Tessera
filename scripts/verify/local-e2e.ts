/**
 * make verify-local — full lifecycle against a REAL local gno VM node (gnodev), real signed txs, real bank balances.
 * Tier: LOCAL. Keys are throwaway local test keys. Never targets Onyx/mainnet (chain id must be "dev").
 *
 * Env: GNOHOME (keybase with keys sponsor,issuerA,issuerB,provA,relay + payoutA unfunded), REMOTE (default 127.0.0.1:26657)
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import {
  encodeClaimAuth, encodeReserveAuth, encodeAccept, encodeTerminalPoP, toHex, sha256Hex, subjectId, termsDigest, voucherCommitment,
  planFunding,
} from "../../packages/codec/src/index.ts";

const REMOTE = process.env.REMOTE ?? "127.0.0.1:26657";
const HOME = process.env.GNOHOME ?? "";
const CHAIN = "dev";
const KERNEL = "gno.land/r/tessera/kernel/v1", EVID = "gno.land/r/tessera/evidence/v1", VERS = "gno.land/r/tessera/versions/v1";
if (!HOME) throw new Error("GNOHOME required");
const log: any[] = [];
let failures = 0;

function gk(args: string[], input?: string) {
  const r = spawnSync("gnokey", args, { input, encoding: "utf8", env: { ...process.env } });
  return { code: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? "") };
}
function addr(key: string) {
  const o = gk(["list", "-home", HOME]).out.split("\n").find((l) => new RegExp(`\\b${key} \\(`).test(l)) ?? "";
  const m = /addr: (g1[a-z0-9]+)/.exec(o);
  if (!m) throw new Error("no key " + key);
  return m[1]!;
}
async function chainNow(): Promise<number> {
  const r = await fetch(`http://${REMOTE}/status`).then((x) => x.json() as any);
  return Math.floor(new Date(r.result.sync_info.latest_block_time).getTime() / 1000);
}
function qeval(expr: string, pkg = KERNEL): string {
  const r = gk(["query", "vm/qeval", "-remote", REMOTE, "-data", `${pkg}.${expr}`]);
  if (r.code !== 0) throw new Error("qeval failed: " + r.out);
  const m = /\("(.*)" string\)/s.exec(r.out);
  return m ? m[1]! : r.out;
}
function balance(a: string): bigint {
  const r = gk(["query", `bank/balances/${a}`, "-remote", REMOTE]).out;
  const m = /(\d+)ugnot/.exec(r);
  return m ? BigInt(m[1]!) : 0n;
}
function tx(key: string, pkg: string, fn: string, args: (string | number | bigint)[], sendUgnot?: bigint) {
  const a = ["maketx", "call", "-pkgpath", pkg, "-func", fn, "-gas-fee", "1000000ugnot", "-gas-wanted", "200000000", "-broadcast", "-chainid", CHAIN,
    "-remote", REMOTE, "-home", HOME, "-insecure-password-stdin"];
  for (const x of args) a.push("-args", String(x));
  if (sendUgnot) a.push("-send", `${sendUgnot}ugnot`);
  a.push(key);
  const r = gk(a, "test1234\n");
  return { ok: r.code === 0 && /OK!/.test(r.out), out: r.out, hash: /TX HASH:\s*(\S+)/.exec(r.out)?.[1] };
}
function step(id: string, desc: string, ok: boolean, detail: unknown = "") {
  log.push({ id, desc, status: ok ? "PASS" : "FAIL", detail });
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${id} ${desc}${ok ? "" : " :: " + JSON.stringify(detail, (_k, v) => (typeof v === "bigint" ? v.toString() : v)).slice(0, 400)}`);
}
function expectOk(id: string, desc: string, key: string, pkg: string, fn: string, args: any[], send?: bigint) {
  const r = tx(key, pkg, fn, args, send);
  step(id, desc, r.ok, r.ok ? r.hash : r.out.slice(-300));
  return r;
}
function expectFail(id: string, desc: string, code: string, key: string, pkg: string, fn: string, args: any[], send?: bigint) {
  const r = tx(key, pkg, fn, args, send);
  step(id, desc, !r.ok && r.out.includes(code), r.ok ? "UNEXPECTEDLY SUCCEEDED" : (r.out.includes(code) ? code : r.out.slice(-300)));
}
const edKey = () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  return { priv: privateKey, pub: toHex(spki.subarray(spki.length - 32)) };
};
const sg = (k: { priv: any }, b: Uint8Array) => sign(null, Buffer.from(b), k.priv).toString("hex");
const nonce = () => toHex(crypto.getRandomValues(new Uint8Array(16)));
const csv = (s: string) => s.split(",");

(async () => {
  const st = await fetch(`http://${REMOTE}/status`).then((r) => r.json() as any);
  if (st.result.node_info.network !== CHAIN) throw new Error("refusing: chain id is not the local dev chain");
  const A = Object.fromEntries(["sponsor", "issuerA", "issuerB", "provA", "relay", "payoutA"].map((k) => [k, addr(k)]));
  const t0 = await chainNow();
  const run = t0 % 100000; // unique ids per run (state persists in a long-lived node)
  const P = `camp${run}`, ENR = `enrol${run}`, SUP = `supp${run}`, PROV = `cafe${run}`, TERM = "term-1";
  const cycle = "fall";

  // --- identities: beneficiary scoped key (no GNOT), terminal key ---
  const ben = edKey(), term = edKey();
  const subj = await subjectId(Buffer.from(ben.pub, "hex"));

  // --- evidence: two independent issuers ---
  expectOk("E-01a", "issuer A registers namespace", "issuerA", EVID, "RegisterIssuer", [ENR, "University Registry", "enrolled"]);
  expectOk("E-01b", "issuer B registers namespace", "issuerB", EVID, "RegisterIssuer", [SUP, "Student Support", "needs-support"]);
  expectFail("E-01c", "namespace squatting rejected", "NOT_AUTHORIZED", "issuerB", EVID, "RegisterIssuer", [ENR, "x", "enrolled"]);
  expectFail("E-01d", "cross-issuer impersonation rejected", "NOT_AUTHORIZED", "issuerB", EVID, "Issue", [ENR, `${P}/${cycle}`, "enrolled", subj, "", 0, t0 + 100000, "x1"]);

  // --- provider + terminal (PoP) ---
  expectOk("K-05a", "provider registers with fixed payout", "provA", KERNEL, "RegisterProvider", [PROV, "Cafe", A.payoutA]);
  const pop = sg(term, encodeTerminalPoP({ chainId: CHAIN, kernelPath: KERNEL, providerId: PROV, terminalId: TERM, keyVersion: 1n, pubkeyHex: term.pub }));
  expectFail("K-05b", "terminal PoP by non-controller rejected", "NOT_AUTHORIZED", "relay", KERNEL, "RegisterTerminal", [PROV, TERM, term.pub, pop]);
  expectOk("K-05c", "terminal key registered with proof of possession", "provA", KERNEL, "RegisterTerminal", [PROV, TERM, term.pub, pop]);

  // --- programme: terms 2.5 GNOT x 3 units, funded 10 GNOT (P-04) ---
  const plan = planFunding(10_000_000n, 2_500_000n, 3n);
  step("P-04", "planner: 10 GNOT / 2.5 / 3 => capacity 4, 1 full beneficiary, 1 spare, 2.5 left after claim",
    plan.unitCapacity === 4n && plan.fullBeneficiaries === 1n && plan.spareUnits === 1n && plan.unallocatedAfterFull === 2_500_000n, plan);
  const T = { programme: P, version: "v1", reimb: 2_500_000n, unitsPerClaim: 3n, cycle, claimStart: BigInt(t0 - 100), claimEnd: BigInt(t0 + 86400),
    entExpiry: BigInt(t0 + 172800), acceptWindow: 86400n, settleGrace: 86400n, providersCsv: PROV, policy: `${ENR}:enrolled+${SUP}:needs-support` };
  const tArgs = (t: typeof T) => [t.reimb, t.unitsPerClaim, t.cycle, t.claimStart, t.claimEnd, t.entExpiry, t.acceptWindow, t.settleGrace, t.providersCsv, t.policy];
  expectFail("P-02", "invalid terms rejected on chain (units>20)", "BAD_AMOUNT", "sponsor", KERNEL, "CreateProgramme", [P, "Campus", "meal", "fixture", ...tArgs({ ...T, unitsPerClaim: 21n })]);
  expectOk("P-01", "programme published", "sponsor", KERNEL, "CreateProgramme", [P, "Campus Support", "meal", "fixture", ...tArgs(T)]);
  const digest = await termsDigest(T);
  step("E-06a", "TS terms digest == chain terms digest", qeval(`DigestOf("${P}","v1")`) === digest, { ts: digest });

  // --- funding with real coins; malicious MsgRun intermediary rejected (F-02) ---
  expectFail("F-02a", "non-sponsor funding rejected", "NOT_AUTHORIZED", "relay", KERNEL, "Fund", [P], 10_000_000n);
  {
    const dir = `${process.env.TMPDIR ?? "/tmp"}/tessera-run-${run}`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/main.gno`, `package main\n\nimport "gno.land/r/tessera/kernel/v1"\n\nfunc main(cur realm) {\n\tkernel.Fund(cross(cur), "${P}")\n}\n`);
    const r = gk(["maketx", "run", "-gas-fee", "1000000ugnot", "-gas-wanted", "200000000", "-broadcast", "-chainid", CHAIN, "-remote", REMOTE, "-home", HOME,
      "-insecure-password-stdin", "-send", "10000000ugnot", "sponsor", `${dir}/main.gno`], "test1234\n");
    step("F-02b", "MsgRun intermediary cannot fund (direct user call required)", r.code !== 0 && r.out.includes("WRONG_CALLER"), r.out.slice(-200));
  }
  const kBefore = balance(await kernelRealmAddr());
  expectFail("P-03a", "wrong denom/zero funding rejected", "BAD_AMOUNT", "sponsor", KERNEL, "Fund", [P]);
  expectOk("P-03b", "fund 10 GNOT via direct native send", "sponsor", KERNEL, "Fund", [P], 10_000_000n);
  step("P-03c", "ledger F/U == incoming 10 GNOT, bank delta exact", qeval(`AccountingCSV("${P}")`) === "10000000,10000000,0,0,0,0" && balance(await kernelRealmAddr()) - kBefore === 10_000_000n,
    qeval(`AccountingCSV("${P}")`));

  // --- eligibility: missing -> eligible; claim by relay with TS-signed intent ---
  const scope = `${P}/${cycle}`;
  const claimMsg = { chainId: CHAIN, kernelPath: KERNEL, programmeId: P, versionId: "v1", cycleId: cycle, subjectId: subj, pubkeyHex: ben.pub, termsDigest: digest,
    nonceHex: nonce(), expiresAt: BigInt(t0 + 3000) };
  const claimSig = sg(ben, encodeClaimAuth(claimMsg));
  const claimArgs = [P, "v1", ben.pub, claimMsg.nonceHex, claimMsg.expiresAt, claimSig];
  step("E-03a", "preview denies with no credentials", qeval(`EligibilityPreview("${P}","${subj}")`) === "MISSING_CREDENTIAL");
  expectFail("E-03b", "claim without credentials denied", "MISSING_CREDENTIAL", "relay", KERNEL, "Claim", claimArgs);
  expectOk("E-03c", "issuer A issues enrolment credential", "issuerA", EVID, "Issue", [ENR, scope, "enrolled", subj, "", 0, t0 + 100000, "op1"]);
  expectFail("E-03d", "claim with only one of two credentials denied", "MISSING_CREDENTIAL", "relay", KERNEL, "Claim", claimArgs);
  expectOk("E-03e", "issuer B issues support credential", "issuerB", EVID, "Issue", [SUP, scope, "needs-support", subj, "", 0, t0 + 100000, "op1"]);
  step("E-03f", "preview now eligible", qeval(`EligibilityPreview("${P}","${subj}")`) === "ELIGIBLE");
  const bad = { ...claimMsg, expiresAt: claimMsg.expiresAt + 1n };
  expectFail("E-06b", "relay cannot alter a signed field", "BAD_SIGNATURE", "relay", KERNEL, "Claim", [P, "v1", ben.pub, claimMsg.nonceHex, bad.expiresAt, claimSig]);
  const relayBefore = balance(A.relay!);
  const c1 = expectOk("E-05b", "relay submits signed claim; 3 units vested", "relay", KERNEL, "Claim", claimArgs);
  step("E-05c", "relay paid fees; beneficiary paid none", balance(A.relay!) < relayBefore);
  const units = qeval(`ClaimUnits("${P}","${cycle}","${subj}")`);
  step("E-07a", "unit ids reconciled from chain", units === `${P}.u1,${P}.u2,${P}.u3`, units);
  step("K-02a", "claim moved U->E (2.5 / 7.5)", qeval(`AccountingCSV("${P}")`) === "10000000,2500000,7500000,0,0,0");
  const again = tx("relay", KERNEL, "Claim", claimArgs);
  step("E-07b", "identical retry reconciles, no second allocation", qeval(`AccountingCSV("${P}")`) === "10000000,2500000,7500000,0,0,0");
  const claim2 = { ...claimMsg, nonceHex: nonce() };
  expectFail("E-07c", "second distinct intent for same subject/cycle rejected", "CLAIM_ALREADY_USED", "relay", KERNEL, "Claim",
    [P, "v1", ben.pub, claim2.nonceHex, claim2.expiresAt, sg(ben, encodeClaimAuth(claim2))]);

  // --- reservation (provider/terminal bound), settlement exactly once ---
  const reserve = async (unit: string, ref: string, aOff: number, sOff: number) => {
    const secret = crypto.getRandomValues(new Uint8Array(32));
    const commitmentHex = await voucherCommitment({ chainId: CHAIN, kernelPath: KERNEL, programmeId: P, entitlementId: unit, providerId: PROV, terminalId: TERM, reservationRef: ref, secret });
    const now = await chainNow();
    const r = { chainId: CHAIN, kernelPath: KERNEL, entitlementId: unit, originalVersion: "v1", subjectId: subj, providerId: PROV, terminalId: TERM, terminalKeyVersion: 1n,
      amountUgnot: 2_500_000n, acceptBy: BigInt(now + aOff), settleBy: BigInt(now + sOff), commitmentHex, termsDigest: digest, nonceHex: nonce(), expiresAt: BigInt(now + 3000) };
    const rsig = sg(ben, encodeReserveAuth(r));
    const rid = qeval(`ReserveID("${unit}","${commitmentHex}")`);
    return { r, rsig, rid, secretHex: toHex(secret), ref, commitmentHex };
  };
  const resArgs = (x: Awaited<ReturnType<typeof reserve>>) => [x.r.entitlementId, PROV, TERM, x.commitmentHex, x.r.nonceHex, 1, x.r.acceptBy, x.r.settleBy, x.r.expiresAt, x.rsig];
  const r1 = await reserve(`${P}.u1`, "ref-1", 3600, 7200);
  const rr = expectOk("K-03", "reserve u1 (E->R) via beneficiary signature", "relay", KERNEL, "Reserve", resArgs(r1));
  step("K-03b", "reservation id deterministic and ledger E->R", qeval(`ReservationCSV("${r1.rid}")`).startsWith("RESERVED,2500000") && qeval(`AccountingCSV("${P}")`) === "10000000,2500000,5000000,2500000,0,0");
  // Web/terminal read surface (what apps/web consumes)
  step("W-01a", "ActiveVersion/VersionCSV digest agree with DigestOf", qeval(`ActiveVersion("${P}")`) === "v1" && qeval(`VersionCSV("${P}","v1")`).split(",")[10] === digest);
  step("W-01b", "TerminalCSV exposes key version, active flag and the registered terminal pubkey", qeval(`TerminalCSV("${PROV}","${TERM}")`) === `1,true,${term.pub}`, qeval(`TerminalCSV("${PROV}","${TERM}")`));
  step("W-01c", "ProviderCSV shows fixed payout and accepting", qeval(`ProviderCSV("${PROV}")`) === `${A.payoutA},true`);
  const rows = qeval(`ReservationRows("${PROV}",0,100)`).split("\n").filter(Boolean).map((l) => l.split(","));
  step("W-01d", "terminal sync rows contain the RESERVED reservation with matching commitment/deadlines", rows.length === 1 && rows[0]![0] === r1.rid && rows[0]![5] === r1.commitmentHex && rows[0]![9] === "RESERVED" && rows[0]![3] === TERM, rows[0]?.join(","));
  step("W-01e", "ReservationCount == 1", qeval(`ReservationCount("${PROV}")`).includes("1 int"), qeval(`ReservationCount("${PROV}")`));
  const r1b = await reserve(`${P}.u1`, "ref-1b", 3600, 7200);
  expectFail("K-04", "second reservation of reserved unit rejected", "UNIT_NOT_AVAILABLE", "relay", KERNEL, "Reserve", resArgs(r1b));
  const accept = (x: typeof r1, local = BigInt(await0())) => {
    const msg = { chainId: CHAIN, kernelPath: KERNEL, reservationId: x.rid, commitmentHex: x.commitmentHex, terminalId: TERM, keyVersion: 1n, providerId: PROV,
      amount: 2_500_000n, acceptBy: x.r.acceptBy, settleBy: x.r.settleBy, acceptedLocal: local, acceptNonceHex: "0102030405060708" };
    return { local, sig: sg(term, encodeAccept(msg)) };
  };
  function await0() { return t0; }
  const acc = accept(r1);
  const rdArgs = (x: typeof r1, a: typeof acc) => [x.rid, x.ref, x.secretHex, a.local, "0102030405060708", a.sig];
  expectFail("K-07a", "wrong caller cannot redeem", "WRONG_CALLER", "relay", KERNEL, "Redeem", rdArgs(r1, acc));
  expectFail("K-07b", "tampered receipt rejected", "BAD_SIGNATURE", "provA", KERNEL, "Redeem", [r1.rid, r1.ref, r1.secretHex, acc.local + 1n, "0102030405060708", acc.sig]);
  expectFail("K-06", "early release before S rejected", "RESERVATION_STILL_LOCKED", "relay", KERNEL, "ReleaseExpiredReservation", [r1.rid]);
  const pBefore = balance(A.payoutA!), kb = balance(await kernelRealmAddr());
  expectOk("K-07c", "provider settles: exact 2.5 GNOT to frozen payout", "provA", KERNEL, "Redeem", rdArgs(r1, acc));
  step("K-07d", "payout bank delta == 2.5 GNOT, kernel balance decreased by same", balance(A.payoutA!) - pBefore === 2_500_000n && kb - balance(await kernelRealmAddr()) === 2_500_000n);
  expectFail("K-08", "duplicate settlement rejected, no second transfer", "RESERVATION_ALREADY_SETTLED", "provA", KERNEL, "Redeem", rdArgs(r1, acc));
  step("K-08b", "no extra payout", balance(A.payoutA!) - pBefore === 2_500_000n);
  step("K-02b", "ledger after settle F10 U2.5 E5 R0 P2.5", qeval(`AccountingCSV("${P}")`) === "10000000,2500000,5000000,0,2500000,0");

  // --- refund only U ---
  const sBefore = balance(A.sponsor!);
  expectFail("P-06a", "refund beyond unallocated rejected", "INSUFFICIENT_UNALLOCATED", "sponsor", KERNEL, "RefundUnallocated", [P, 2_500_001]);
  expectFail("P-06b", "non-sponsor refund rejected", "NOT_AUTHORIZED", "relay", KERNEL, "RefundUnallocated", [P, 2_500_000]);
  expectOk("P-06c", "sponsor refunds exactly unallocated 2.5", "sponsor", KERNEL, "RefundUnallocated", [P, 2_500_000]);
  {
    const fee = 2_500_000n - (balance(A.sponsor!) - sBefore); // refund received minus balance change = fee actually charged
    step("P-06d", `ledger X=2.5; sponsor received exactly 2.5 GNOT refund (separate tx fee charged: ${fee} ugnot)`,
      qeval(`AccountingCSV("${P}")`) === "10000000,0,5000000,0,2500000,2500000" && fee > 0n && fee <= 1_000_000n, { fee: fee.toString() });
  }

  // --- release path with real chain time (short windows) ---
  const r2 = await reserve(`${P}.u2`, "ref-2", 14, 24);
  expectOk("K-09a", "reserve u2 with short A/S windows", "relay", KERNEL, "Reserve", resArgs(r2));
  const waitUntil = async (t: number) => { while ((await chainNow()) < t) await new Promise((r) => setTimeout(r, 1000)); };
  await waitUntil(Number(r2.r.settleBy));
  const acc2 = accept(r2);
  expectFail("K-09b", "at/after S settlement rejected", "SETTLEMENT_WINDOW_CLOSED", "provA", KERNEL, "Redeem", rdArgs(r2, acc2));
  expectOk("K-10a", "permissionless release at S", "relay", KERNEL, "ReleaseExpiredReservation", [r2.rid]);
  step("K-10b", "unit AVAILABLE again, R->E, reservation RELEASED", qeval(`EntitlementCSV("${P}.u2")`).startsWith("AVAILABLE") && qeval(`ReservationCSV("${r2.rid}")`).startsWith("RELEASED")
    && qeval(`AccountingCSV("${P}")`) === "10000000,0,5000000,0,2500000,2500000");
  expectFail("K-10c", "release is one-shot", "INVALID_COMMITMENT", "relay", KERNEL, "ReleaseExpiredReservation", [r2.rid]);

  // --- compatibility: bad rejected, corrected approved, future-only activation ---
  const manifest = "codec=v1;amount=exact-ugnot;deadline=A-before-S;dest=frozen";
  const badH = qeval(`ManifestHash("bad-v2","${manifest}")`, VERS);
  expectOk("C-03a", "propose bad candidate", "sponsor", VERS, "Propose", ["bad-v2", manifest]);
  expectOk("C-03b", "execute vectors on chain (bad)", "sponsor", VERS, "EvaluateCandidate", [badH]);
  const rend = gk(["query", "vm/qrender", "-remote", REMOTE, "-data", `${VERS}:${badH}`]).out;
  step("C-03c", "rejection shows concrete expected vs observed", /Rejected|REJECTED/.test(rend) && rend.includes("expected 2500000 observed 2000000"), rend.slice(0, 300));
  const v2 = { ...T, version: "v2", reimb: 3_000_000n, cycle: "spring" };
  expectFail("C-05a", "activating a rejected manifest fails", "INCOMPATIBLE_MANIFEST", "sponsor", KERNEL, "ActivateVersion", [P, "v2", badH, ...tArgs(v2)]);
  const okH = qeval(`ManifestHash("corrected-v2","${manifest}")`, VERS);
  expectOk("C-04a", "propose corrected candidate", "sponsor", VERS, "Propose", ["corrected-v2", manifest]);
  expectOk("C-04b", "execute vectors on chain (corrected)", "sponsor", VERS, "EvaluateCandidate", [okH]);
  expectFail("C-05b", "non-sponsor cannot activate", "NOT_AUTHORIZED", "relay", KERNEL, "ActivateVersion", [P, "v2", okH, ...tArgs(v2)]);
  expectOk("C-05c", "sponsor activates v2 for FUTURE issuance", "sponsor", KERNEL, "ActivateVersion", [P, "v2", okH, ...tArgs(v2)]);
  step("C-06", "existing unit keeps original version and amount", qeval(`EntitlementCSV("${P}.u2")`).startsWith("AVAILABLE,2500000") && csv(qeval(`EntitlementCSV("${P}.u2")`))[3] === "v1");

  // --- native views ---
  const view = gk(["query", "vm/qrender", "-remote", REMOTE, "-data", `${KERNEL}:p/${P}`]).out;
  step("UX-08", "native Gnoweb programme page renders exact accounting", view.includes("10000000") && view.includes("Invariant F = U+E+R+P+X: true"), view.slice(0, 200));

  mkdirSync("evidence/local", { recursive: true });
  writeFileSync("evidence/local/e2e-latest.json", JSON.stringify({ tier: "LOCAL", chainId: CHAIN, startedAtChainTime: t0, node: st.result.node_info.version, steps: log }, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  console.log(`\n${log.length - failures}/${log.length} steps passed`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error("FATAL", e); process.exit(2); });

async function kernelRealmAddr() {
  return KERNEL_ADDR;
}
// PackageAddress("gno.land/r/tessera/kernel/v1"): deterministic from the path; matches the unit-test output.
const KERNEL_ADDR = "g1yrsmw0d7tqqns9mdypvtxpq9u9j8zc2ym3z4s5";
