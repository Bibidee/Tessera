import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { verify, createPublicKey } from "node:crypto";
import { encodeClaimAuth, encodeReserveAuth, formatGnot, fromHex, isId, parseGnot, planFunding, toHex, Writer } from "./index.ts";

const vec = JSON.parse(readFileSync(new URL("../../test-vectors/vectors.json", import.meta.url), "utf8"));
const rebuild = (o: any) => ({ ...o, expiresAt: BigInt(o.expiresAt), ...(o.terminalKeyVersion !== undefined && { terminalKeyVersion: BigInt(o.terminalKeyVersion), amountUgnot: BigInt(o.amountUgnot), acceptBy: BigInt(o.acceptBy), settleBy: BigInt(o.settleBy) }) });

describe("canonical codec golden vectors", () => {
  it("claim bytes match the published vector and its Ed25519 signature verifies", () => {
    const b = encodeClaimAuth(rebuild(vec.claim));
    expect(toHex(b)).toBe(vec.claimBytes);
    const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(vec.pubkey, "hex")]);
    expect(verify(null, Buffer.from(b), createPublicKey({ key: spki, format: "der", type: "spki" }), Buffer.from(vec.claimSig, "hex"))).toBe(true);
  });
  it("reserve bytes match the published vector", () => {
    expect(toHex(encodeReserveAuth(rebuild(vec.reserve)))).toBe(vec.reserveBytes);
  });
  it("any single changed field changes the bytes (domain/field binding)", () => {
    const base = toHex(encodeClaimAuth(rebuild(vec.claim)));
    for (const k of ["chainId", "kernelPath", "programmeId", "versionId", "cycleId"] as const) {
      expect(toHex(encodeClaimAuth(rebuild({ ...vec.claim, [k]: vec.claim[k] + "x" })))).not.toBe(base);
    }
    expect(toHex(encodeClaimAuth(rebuild({ ...vec.claim, expiresAt: "1800000001" })))).not.toBe(base);
  });
  it("rejects malformed inputs", () => {
    expect(() => encodeClaimAuth(rebuild({ ...vec.claim, programmeId: "Bad ID" }))).toThrow();
    expect(() => encodeClaimAuth(rebuild({ ...vec.claim, pubkeyHex: "00" }))).toThrow();
    expect(() => encodeClaimAuth(rebuild({ ...vec.claim, pubkeyHex: "AB".repeat(32) }))).toThrow(); // uppercase hex refused
    expect(() => new Writer("d").u64(-1n)).toThrow();
    expect(() => new Writer("d").u64(1n << 63n)).toThrow();
    expect(() => new Writer("d").str("x".repeat(1025))).toThrow();
  });
  it("boundary integers encode big-endian", () => {
    expect(toHex(new Writer("A").u64((1n << 63n) - 1n).out())).toBe("00000001" + "41" + "7fffffffffffffff");
  });
});

describe("amounts are integer-safe (P-04, K-01)", () => {
  it("parses decimal GNOT without floats and rejects >6 decimals", () => {
    expect(parseGnot("2.5")).toBe(2_500_000n);
    expect(parseGnot("10")).toBe(10_000_000n);
    expect(parseGnot("0.000001")).toBe(1n);
    for (const bad of ["", "1.0000001", "-1", "1e3", ".5", "1.", "1,5", "abc", "9999999999999"]) expect(() => parseGnot(bad), bad).toThrow();
    expect(formatGnot(2_500_000n)).toBe("2.5");
    expect(formatGnot(1n)).toBe("0.000001");
  });
  it("0.1+0.2 style float traps do not occur", () => {
    expect(parseGnot("0.1") + parseGnot("0.2")).toBe(parseGnot("0.3"));
  });
  it("reference scenario: 10 GNOT / 2.5 per unit / 3 units", () => {
    const p = planFunding(10_000_000n, 2_500_000n, 3n);
    expect(p).toMatchObject({ unitCapacity: 4n, fullBeneficiaries: 1n, spareUnits: 1n, remainder: 0n, unallocatedAfterFull: 2_500_000n });
  });
  it("planner leaves a remainder when principal is not a multiple", () => {
    expect(planFunding(10_000_001n, 2_500_000n, 3n).remainder).toBe(1n);
    expect(() => planFunding(1n, 0n, 3n)).toThrow();
  });
});

describe("identifiers / hex", () => {
  it("canonical ids only", () => {
    expect(isId("campus-1.cycle_2")).toBe(true);
    for (const bad of ["", "UP", "a b", "x".repeat(65)]) expect(isId(bad)).toBe(false);
  });
  it("fromHex strict", () => {
    expect(fromHex("00ff").length).toBe(2);
    expect(() => fromHex("00FF")).toThrow();
    expect(() => fromHex("0")).toThrow();
  });
});
