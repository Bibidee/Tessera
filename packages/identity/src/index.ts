/**
 * Scoped beneficiary/terminal identity: Ed25519 via WebCrypto, passphrase-encrypted portable backup
 * (PBKDF2-SHA256 + AES-256-GCM, random salt/iv, header bound as AEAD additional data).
 * No server custody, no recovery without the passphrase. Never log keys or passphrases.
 */
import { fromHex, subjectId, toHex } from "@tessera/codec";

export interface Identity {
  privateKey: CryptoKey; // extractable only so the user can export an encrypted backup
  publicKeyHex: string;
  subjectId: string;
}
export const KDF_ITERATIONS = 600_000;

const b64u = (p: Uint8Array) => Buffer.from(p).toString("base64url");
const unb64u = (s: string) => new Uint8Array(Buffer.from(s, "base64url"));
const enc = new TextEncoder();
const buf = (p: Uint8Array) => p as unknown as BufferSource;

export async function generateIdentity(): Promise<Identity> {
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return fromKeyPair(kp.privateKey, kp.publicKey);
}
async function fromKeyPair(privateKey: CryptoKey, publicKey: CryptoKey): Promise<Identity> {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
  return { privateKey, publicKeyHex: toHex(raw), subjectId: await subjectId(raw) };
}
export async function signBytes(id: { privateKey: CryptoKey }, msg: Uint8Array): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, id.privateKey, buf(msg))));
}
export async function verifyBytes(pubHex: string, msg: Uint8Array, sigHex: string): Promise<boolean> {
  const k = await crypto.subtle.importKey("raw", buf(fromHex(pubHex, 32)), { name: "Ed25519" }, false, ["verify"]);
  return crypto.subtle.verify({ name: "Ed25519" }, k, buf(fromHex(sigHex, 64)), buf(msg));
}

export interface BackupFile {
  v: 1;
  kind: "tessera-identity" | "tessera-terminal-queue";
  scope: { chainId: string; kernelPath: string };
  fingerprint: string; // public, lets the restorer confirm the right identity before use
  kdf: { name: "PBKDF2"; hash: "SHA-256"; iter: number; salt: string };
  iv: string;
  ct: string;
}
const header = (b: Omit<BackupFile, "iv" | "ct"> & { iv: string }) =>
  enc.encode(JSON.stringify({ v: b.v, kind: b.kind, scope: b.scope, fingerprint: b.fingerprint, kdf: b.kdf, iv: b.iv }));

async function deriveKey(pass: string, salt: Uint8Array, iter: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", buf(enc.encode(pass.normalize("NFKC"))), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: buf(salt), iterations: iter }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export function checkPassphrase(p: string): string | null {
  if (p.length < 10) return "Use at least 10 characters.";
  return null;
}
export async function encryptPayload(kind: BackupFile["kind"], scope: BackupFile["scope"], fingerprint: string, payload: Uint8Array, pass: string, iter = KDF_ITERATIONS): Promise<BackupFile> {
  const weak = checkPassphrase(pass);
  if (weak) throw new Error("WEAK_PASSPHRASE: " + weak);
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const shell = { v: 1 as const, kind, scope, fingerprint, kdf: { name: "PBKDF2" as const, hash: "SHA-256" as const, iter, salt: b64u(salt) }, iv: b64u(iv) };
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(header(shell)) }, await deriveKey(pass, salt, iter), buf(payload));
  return { ...shell, ct: b64u(new Uint8Array(ct)) };
}
export async function decryptPayload(f: BackupFile, pass: string): Promise<Uint8Array> {
  if (f?.v !== 1 || !f.kdf || f.kdf.name !== "PBKDF2" || f.kdf.hash !== "SHA-256") throw new Error("UNSUPPORTED_FORMAT");
  if (!Number.isInteger(f.kdf.iter) || f.kdf.iter < 1 || f.kdf.iter > 5_000_000) throw new Error("UNSUPPORTED_FORMAT");
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(unb64u(f.iv)), additionalData: buf(header(f)) }, await deriveKey(pass, unb64u(f.kdf.salt), f.kdf.iter), buf(unb64u(f.ct)));
    return new Uint8Array(pt);
  } catch {
    throw new Error("BACKUP_INVALID: wrong passphrase or the file was altered");
  }
}

export async function exportIdentityBackup(id: Identity, scope: BackupFile["scope"], pass: string, iter?: number): Promise<BackupFile> {
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", id.privateKey));
  return encryptPayload("tessera-identity", scope, id.publicKeyHex, pkcs8, pass, iter);
}
/** Restores and verifies that the decrypted key really corresponds to the advertised public fingerprint. */
export async function importIdentityBackup(f: BackupFile, pass: string, expectScope?: BackupFile["scope"]): Promise<Identity> {
  if (f.kind !== "tessera-identity") throw new Error("UNSUPPORTED_FORMAT");
  if (expectScope && (f.scope.chainId !== expectScope.chainId || f.scope.kernelPath !== expectScope.kernelPath)) throw new Error("WRONG_NETWORK");
  const pkcs8 = await decryptPayload(f, pass);
  const priv = await crypto.subtle.importKey("pkcs8", buf(pkcs8), { name: "Ed25519" }, true, ["sign"]);
  // derive the public key by signing/verifying a probe against the advertised fingerprint
  const probe = enc.encode("tessera-restore-probe");
  const sig = toHex(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, priv, buf(probe))));
  if (!(await verifyBytes(f.fingerprint, probe, sig))) throw new Error("FINGERPRINT_MISMATCH");
  return { privateKey: priv, publicKeyHex: f.fingerprint, subjectId: await subjectId(fromHex(f.fingerprint, 32)) };
}
