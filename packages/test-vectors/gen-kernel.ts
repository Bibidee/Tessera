/** Generates signed kernel scenario fixtures (TEST seeds only) for gno/r/tessera/kernel/v1 tests. */
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { writeFileSync } from "node:fs";
import { encodeClaimAuth, encodeReserveAuth, encodeAccept, encodeTerminalPoP, toHex, sha256Hex, subjectId, termsDigest, voucherCommitment } from "../codec/src/index.ts";

function keypair(seedHex: string) {
  const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seedHex, "hex")]);
  const priv = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  const spki = createPublicKey(priv).export({ format: "der", type: "spki" });
  return { priv, pub: toHex(spki.subarray(spki.length - 32)) };
}
const sig = (k: ReturnType<typeof keypair>, b: Uint8Array) => sign(null, Buffer.from(b), k.priv).toString("hex");

const chainId = "dev", kernelPath = "gno.land/r/tessera/kernel/v1";
const ben = keypair("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
const term = keypair("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb");
const T = { programme: "campus-1", version: "v1", reimb: 2_500_000n, unitsPerClaim: 3n, cycle: "2026-fall", claimStart: 900_000n, claimEnd: 2_000_000n,
  entExpiry: 3_000_000n, acceptWindow: 2_592_000n, settleGrace: 604_800n, providersCsv: "cafe-a,cafe-b", policy: "enrol:enrolled+support:needs-support" };
const digest = await termsDigest(T);
const subj = await subjectId(Buffer.from(ben.pub, "hex"));
const nonce = (n: number) => n.toString(16).padStart(2, "0").repeat(16);
const exp = 1_003_600n;

const claimMsg = { chainId, kernelPath, programmeId: T.programme, versionId: "v1", cycleId: T.cycle, subjectId: subj, pubkeyHex: ben.pub, termsDigest: digest, nonceHex: nonce(1), expiresAt: exp };
const claimSig = sig(ben, encodeClaimAuth(claimMsg));

async function reservation(unit: string, n: number, ref: string, secretByte: string, prov = "cafe-a", tid = "term-1") {
  const secret = Buffer.from(secretByte.repeat(32), "hex");
  const commitmentHex = await voucherCommitment({ chainId, kernelPath, programmeId: T.programme, entitlementId: unit, providerId: prov, terminalId: tid, reservationRef: ref, secret });
  const r = { chainId, kernelPath, entitlementId: unit, originalVersion: "v1", subjectId: subj, providerId: prov, terminalId: tid, terminalKeyVersion: 1n,
    amountUgnot: 2_500_000n, acceptBy: 1_086_400n, settleBy: 1_172_800n, commitmentHex, termsDigest: digest, nonceHex: nonce(n), expiresAt: exp };
  const rid = "r-" + (await sha256Hex(new TextEncoder().encode(unit + "|" + commitmentHex))).slice(0, 24);
  const acc = { chainId, kernelPath, reservationId: rid, commitmentHex, terminalId: tid, keyVersion: 1n, providerId: prov, amount: 2_500_000n,
    acceptBy: r.acceptBy, settleBy: r.settleBy, acceptedLocal: 1_050_000n, acceptNonceHex: "0102030405060708" };
  return { unit, ref, secretHex: secret.toString("hex"), commitmentHex, rid, reserveSig: sig(ben, encodeReserveAuth(r)), nonceHex: r.nonceHex, acceptSig: sig(term, encodeAccept(acc)) };
}
const r1 = await reservation("campus-1.u1", 2, "ref-1", "ab");
const r2 = await reservation("campus-1.u2", 3, "ref-2", "cd");
const claim2Sig = sig(ben, encodeClaimAuth({ ...claimMsg, nonceHex: nonce(9) }));
const r1b = await reservation("campus-1.u1", 10, "ref-1b", "ee");
const r2b = await reservation("campus-1.u2", 11, "ref-2b", "ff");
const r3c = await reservation("campus-1.u3", 12, "ref-3c", "99", "cafe-c", "term-c");
const popC = sig(term, encodeTerminalPoP({ chainId, kernelPath, providerId: "cafe-c", terminalId: "term-c", keyVersion: 1n, pubkeyHex: term.pub }));
const pop = sig(term, encodeTerminalPoP({ chainId, kernelPath, providerId: "cafe-a", terminalId: "term-1", keyVersion: 1n, pubkeyHex: term.pub }));

// ---- second programme: workshop supply (P-08), with a future v2 (C-04/C-06) ----
const W1 = { programme: "work-1", version: "v1", reimb: 2_000_000n, unitsPerClaim: 2n, cycle: "w-1", claimStart: 900_000n, claimEnd: 2_000_000n,
  entExpiry: 3_000_000n, acceptWindow: 2_592_000n, settleGrace: 604_800n, providersCsv: "cafe-d", policy: "reg2:registered" };
const W2 = { ...W1, version: "v2", reimb: 3_000_000n, unitsPerClaim: 1n, cycle: "w-2" };
const dW1 = await termsDigest(W1), dW2 = await termsDigest(W2);
const wclaim1 = sig(ben, encodeClaimAuth({ ...claimMsg, programmeId: "work-1", versionId: "v1", cycleId: "w-1", termsDigest: dW1, nonceHex: nonce(21) }));
const wclaim2 = sig(ben, encodeClaimAuth({ ...claimMsg, programmeId: "work-1", versionId: "v2", cycleId: "w-2", termsDigest: dW2, nonceHex: nonce(22) }));
const wsecret = Buffer.from("77".repeat(32), "hex");
const wcommit = await voucherCommitment({ chainId, kernelPath, programmeId: "work-1", entitlementId: "work-1.u1", providerId: "cafe-d", terminalId: "term-d", reservationRef: "ref-w", secret: wsecret });
const wrid = "r-" + (await sha256Hex(new TextEncoder().encode("work-1.u1|" + wcommit))).slice(0, 24);
const wres = sig(ben, encodeReserveAuth({ chainId, kernelPath, entitlementId: "work-1.u1", originalVersion: "v1", subjectId: subj, providerId: "cafe-d", terminalId: "term-d",
  terminalKeyVersion: 1n, amountUgnot: 2_000_000n, acceptBy: 1_086_400n, settleBy: 1_172_800n, commitmentHex: wcommit, termsDigest: dW1, nonceHex: nonce(23), expiresAt: exp }));
const wacc = sig(term, encodeAccept({ chainId, kernelPath, reservationId: wrid, commitmentHex: wcommit, terminalId: "term-d", keyVersion: 1n, providerId: "cafe-d", amount: 2_000_000n,
  acceptBy: 1_086_400n, settleBy: 1_172_800n, acceptedLocal: 1_050_000n, acceptNonceHex: "0102030405060708" }));
const popD = sig(term, encodeTerminalPoP({ chainId, kernelPath, providerId: "cafe-d", terminalId: "term-d", keyVersion: 1n, pubkeyHex: term.pub }));

const q = (s: string) => JSON.stringify(s);
const out = `package kernel

// GENERATED by packages/test-vectors/gen-kernel.ts — TEST seeds only, never real keys.

const (
	fxBenPub     = ${q(ben.pub)}
	fxSubject    = ${q(subj)}
	fxTermPub    = ${q(term.pub)}
	fxDigest     = ${q(digest)}
	fxClaimNonce = ${q(nonce(1))}
	fxClaimSig   = ${q(claimSig)}
	fxPoP        = ${q(pop)}
	fxExp        = ${exp}
	fxAcceptNonce = "0102030405060708"
	fxAccepted   = 1050000

	fxU1 = ${q(r1.unit)}
	fxR1Ref = ${q(r1.ref)}
	fxR1Secret = ${q(r1.secretHex)}
	fxR1Commit = ${q(r1.commitmentHex)}
	fxR1ID = ${q(r1.rid)}
	fxR1Nonce = ${q(r1.nonceHex)}
	fxR1Sig = ${q(r1.reserveSig)}
	fxR1Accept = ${q(r1.acceptSig)}

	fxU2 = ${q(r2.unit)}
	fxR2Ref = ${q(r2.ref)}
	fxR2Secret = ${q(r2.secretHex)}
	fxR2Commit = ${q(r2.commitmentHex)}
	fxR2ID = ${q(r2.rid)}
	fxR2Nonce = ${q(r2.nonceHex)}
	fxR2Sig = ${q(r2.reserveSig)}
	fxR2Accept = ${q(r2.acceptSig)}

	fxClaim2Sig = ${q(claim2Sig)}
	fxPopC = ${q(popC)}
	fxR1bCommit = ${q(r1b.commitmentHex)}
	fxR1bNonce = ${q(r1b.nonceHex)}
	fxR1bSig = ${q(r1b.reserveSig)}
	fxR2bCommit = ${q(r2b.commitmentHex)}
	fxR2bNonce = ${q(r2b.nonceHex)}
	fxR2bSig = ${q(r2b.reserveSig)}
	fxU3 = "campus-1.u3"
	fxR3cCommit = ${q(r3c.commitmentHex)}
	fxR3cNonce = ${q(r3c.nonceHex)}
	fxR3cSig = ${q(r3c.reserveSig)}

	fxWDigest1 = ${q(dW1)}
	fxWDigest2 = ${q(dW2)}
	fxWClaim1Sig = ${q(wclaim1)}
	fxWClaim2Sig = ${q(wclaim2)}
	fxPopD = ${q(popD)}
	fxWRef = "ref-w"
	fxWSecret = ${q(wsecret.toString("hex"))}
	fxWCommit = ${q(wcommit)}
	fxWRID = ${q(wrid)}
	fxWResNonce = ${q(nonce(23))}
	fxWResSig = ${q(wres)}
	fxWAccept = ${q(wacc)}

	fxAcceptBy = 1086400
	fxSettleBy = 1172800
)
`;
writeFileSync(new URL("../../gno/r/tessera/kernel/v1/fixtures_test.gno", import.meta.url), out);
console.log("kernel fixtures written; digest", digest);
