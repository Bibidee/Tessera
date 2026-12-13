import { describe, expect, it } from "vitest";
import { exportIdentityBackup, generateIdentity, importIdentityBackup, signBytes, verifyBytes, decryptPayload } from "./index.ts";

const scope = { chainId: "dev", kernelPath: "gno.land/r/tessera/kernel/v1" };
const FAST = 1000; // iterations reduced ONLY in tests for speed; production default is 600k
const PASS = "correct horse battery";

describe("identity backup (E-09)", () => {
  it("round-trips and restores the same subject, which signs verifiably", async () => {
    const id = await generateIdentity();
    const f = await exportIdentityBackup(id, scope, PASS, FAST);
    const back = await importIdentityBackup(JSON.parse(JSON.stringify(f)), PASS, scope);
    expect(back.subjectId).toBe(id.subjectId);
    const msg = new TextEncoder().encode("hello");
    expect(await verifyBytes(id.publicKeyHex, msg, await signBytes(back, msg))).toBe(true);
  });
  it("wrong passphrase fails", async () => {
    const f = await exportIdentityBackup(await generateIdentity(), scope, PASS, FAST);
    await expect(importIdentityBackup(f, "not the passphrase!!")).rejects.toThrow(/BACKUP_INVALID/);
  });
  it("tampered ciphertext, header, fingerprint, salt or iv fail", async () => {
    const f = await exportIdentityBackup(await generateIdentity(), scope, PASS, FAST);
    const flip = (s: string) => (s[0] === "A" ? "B" : "A") + s.slice(1);
    for (const mut of [
      { ct: flip(f.ct) }, { iv: flip(f.iv) }, { kdf: { ...f.kdf, salt: flip(f.kdf.salt) } },
      { scope: { ...f.scope, chainId: "gnoland-1" } }, { fingerprint: "00".repeat(32) },
    ]) await expect(importIdentityBackup({ ...f, ...mut } as any, PASS), JSON.stringify(Object.keys(mut))).rejects.toThrow();
  });
  it("refuses a backup scoped to a different network", async () => {
    const f = await exportIdentityBackup(await generateIdentity(), scope, PASS, FAST);
    await expect(importIdentityBackup(f, PASS, { chainId: "gnoland-1", kernelPath: scope.kernelPath })).rejects.toThrow("WRONG_NETWORK");
  });
  it("rejects weak passphrases and absurd KDF parameters", async () => {
    await expect(exportIdentityBackup(await generateIdentity(), scope, "short", FAST)).rejects.toThrow(/WEAK_PASSPHRASE/);
    const f = await exportIdentityBackup(await generateIdentity(), scope, PASS, FAST);
    await expect(decryptPayload({ ...f, kdf: { ...f.kdf, iter: 2_000_000_000 } }, PASS)).rejects.toThrow("UNSUPPORTED_FORMAT");
  });
  it("a backup contains no plaintext key material or passphrase", async () => {
    const id = await generateIdentity();
    const text = JSON.stringify(await exportIdentityBackup(id, scope, PASS, FAST));
    expect(text).not.toContain(PASS);
    const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", id.privateKey)).toString("base64");
    expect(text).not.toContain(pkcs8.slice(16, 40));
  });
});
