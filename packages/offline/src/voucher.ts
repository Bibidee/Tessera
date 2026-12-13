/** Voucher QR payload: `tessera:v1:<base64url canonical bytes>`. Not a URL; the secret never appears in a URL or on chain before redemption. */
import { fromHex, sha256Hex, toHex, Writer, voucherCommitment } from "@tessera/codec";

export const QR_PREFIX = "tessera:v1:";
export const QR_MAX_CHARS = 700;
export const DOMAIN_QR = "TESSERA-QR-V1";

export interface Voucher {
  chainId: string; kernelPath: string; reservationId: string; entitlementId: string; programmeId: string;
  providerId: string; terminalId: string; ref: string; secretHex: string;
}

export async function encodeVoucher(v: Voucher): Promise<string> {
  const body = new Writer(DOMAIN_QR).str(v.chainId).str(v.kernelPath).str(v.reservationId).str(v.entitlementId).str(v.programmeId)
    .str(v.providerId).str(v.terminalId).str(v.ref).bytes(fromHex(v.secretHex, 32)).out();
  const check = (await sha256Hex(body)).slice(0, 8); // detects mistyped manual codes; not a security control
  const out = QR_PREFIX + Buffer.from(body).toString("base64url") + "." + check;
  if (out.length > QR_MAX_CHARS) throw new Error("QR_TOO_LARGE");
  return out;
}

export type ParseResult = { ok: true; voucher: Voucher } | { ok: false; reason: "MALFORMED" | "UNSUPPORTED" | "OVERSIZE" };

export async function parseVoucher(input: string): Promise<ParseResult> {
  const s = input.trim();
  if (s.length > QR_MAX_CHARS) return { ok: false, reason: "OVERSIZE" };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || s.startsWith("http")) return { ok: false, reason: "MALFORMED" }; // never navigate; scanner input is untrusted
  if (!s.startsWith(QR_PREFIX)) return { ok: false, reason: s.startsWith("tessera:") ? "UNSUPPORTED" : "MALFORMED" };
  const [b64, check, extra] = s.slice(QR_PREFIX.length).split(".");
  if (!b64 || !check || extra !== undefined || !/^[A-Za-z0-9_-]+$/.test(b64) || !/^[0-9a-f]{8}$/.test(check)) return { ok: false, reason: "MALFORMED" };
  const body = new Uint8Array(Buffer.from(b64, "base64url"));
  if (Buffer.from(body).toString("base64url") !== b64) return { ok: false, reason: "MALFORMED" }; // non-canonical encoding
  if ((await sha256Hex(body)).slice(0, 8) !== check) return { ok: false, reason: "MALFORMED" };
  try {
    const r = new Reader(body);
    if (r.str() !== DOMAIN_QR) return { ok: false, reason: "UNSUPPORTED" };
    const v: Voucher = { chainId: r.str(), kernelPath: r.str(), reservationId: r.str(), entitlementId: r.str(), programmeId: r.str(),
      providerId: r.str(), terminalId: r.str(), ref: r.str(), secretHex: toHex(r.bytes(32)) };
    r.end(); // trailing bytes rejected
    return { ok: true, voucher: v };
  } catch {
    return { ok: false, reason: "MALFORMED" };
  }
}

class Reader {
  private i = 0;
  constructor(private b: Uint8Array) {}
  private u32() {
    if (this.i + 4 > this.b.length) throw new Error("short");
    const n = new DataView(this.b.buffer, this.b.byteOffset + this.i, 4).getUint32(0, false);
    this.i += 4;
    return n;
  }
  bytes(want?: number): Uint8Array {
    const n = this.u32();
    if (n > 1024 || (want !== undefined && n !== want) || this.i + n > this.b.length) throw new Error("bad len");
    const o = this.b.slice(this.i, this.i + n);
    this.i += n;
    return o;
  }
  str(): string { return new TextDecoder("utf-8", { fatal: true }).decode(this.bytes()); }
  end() { if (this.i !== this.b.length) throw new Error("trailing"); }
}

export { voucherCommitment };
