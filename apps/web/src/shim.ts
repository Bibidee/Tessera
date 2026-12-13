/** Minimal Buffer shim for the shared packages (they only use from/toString with base64url). Avoids bundling a polyfill. */
const toB64u = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const fromB64u = (s: string) => { if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("bad base64url"); const t = atob(s.replace(/-/g, "+").replace(/_/g, "/")  + "=".repeat((4 - (s.length % 4)) % 4)); return Uint8Array.from(t, (c) => c.charCodeAt(0)); };
const BufferShim = {
  from(x: Uint8Array | string, enc?: string): Uint8Array {
    const u = typeof x === "string" ? (enc === "base64url" ? fromB64u(x) : new TextEncoder().encode(x)) : x;
    const b = new Uint8Array(u.length); b.set(u);
    Object.defineProperty(b, "toString", { value: (e?: string) => (e === "base64url" ? toB64u(b) : new TextDecoder().decode(b)) });
    return b;
  },
};
(globalThis as any).Buffer ??= BufferShim;
