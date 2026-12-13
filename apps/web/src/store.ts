/** Local persistence (IndexedDB), namespaced per network. Browser storage can be evicted: that is why backups are mandatory before claiming. */
import { STORAGE_NS } from "./config";
import type { Identity } from "@tessera/identity";

const DB = STORAGE_NS;
function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { for (const s of ["kv", "vouchers"]) r.result.createObjectStore(s); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx<T>(store: string, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((res, rej) => { const r = f(db.transaction(store, mode).objectStore(store)); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
export const kvGet = <T,>(k: string) => tx<T | undefined>("kv", "readonly", (s) => s.get(k));
export const kvSet = (k: string, v: unknown) => tx("kv", "readwrite", (s) => s.put(v, k));
export const kvDel = (k: string) => tx("kv", "readwrite", (s) => s.delete(k));
export const voucherPut = (id: string, v: unknown) => tx("vouchers", "readwrite", (s) => s.put(v, id));
export const voucherGet = <T,>(id: string) => tx<T | undefined>("vouchers", "readonly", (s) => s.get(id));
export const voucherAll = () => tx<unknown[]>("vouchers", "readonly", (s) => s.getAll());

export interface StoredIdentity { privateKey: CryptoKey; publicKeyHex: string; subjectId: string; backedUpAt: number | null; createdAt: number }
export const loadIdentity = () => kvGet<StoredIdentity>("identity");
export const saveIdentity = (i: Identity, backedUpAt: number | null) => kvSet("identity", { ...i, backedUpAt, createdAt: Date.now() });
