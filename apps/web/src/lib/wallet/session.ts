// Staying unlocked in this tab. Unlocking takes the passphrase every time the page loads, which made
// people refresh less and wait more. After an unlock the seed is kept encrypted for this tab only:
// the ciphertext sits in sessionStorage (gone when the tab closes), and the AES key that opens it is
// a non-extractable CryptoKey in IndexedDB, so the key itself can never be read out, only used by
// this site while a tab of it still holds the ciphertext. "Lock" removes both.
import { keysFromSeed, type Unlocked } from "./vault";

const DB = "wicketgate-session";
const STORE = "tab-keys";
const slot = (accountId: string) => `wg-unlocked:${accountId}`;
const DAY = 24 * 60 * 60 * 1000;

interface Held {
  tab: string;
  iv: string;
  ct: string;
}

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => {
      d.close();
      resolve(req ? req.result : undefined);
    };
    tx.onerror = () => reject(tx.error);
  });
}

/** Keeps `seed` for this tab. Never throws: if the browser refuses, the page simply asks again next time. */
export async function holdInTab(accountId: string, seed: Uint8Array): Promise<void> {
  try {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, seed));
    const tab = b64(crypto.getRandomValues(new Uint8Array(12)));
    await idb("readwrite", (s) => s.put({ key, at: Date.now() }, tab));
    sessionStorage.setItem(slot(accountId), JSON.stringify({ tab, iv: b64(iv), ct: b64(ct) } satisfies Held));
  } catch {
    /* private window or storage refused */
  }
}

/** The keys this tab is still holding for `accountId`, if any. */
export async function heldInTab(accountId: string): Promise<Unlocked | undefined> {
  try {
    sweep();
    const raw = sessionStorage.getItem(slot(accountId));
    if (!raw) return undefined;
    const h = JSON.parse(raw) as Held;
    const row = await idb<{ key: CryptoKey; at: number }>("readonly", (s) => s.get(h.tab));
    if (!row) return undefined;
    const seed = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(h.iv) }, row.key, unb64(h.ct)));
    const keys = await keysFromSeed(seed);
    seed.fill(0);
    return keys.accountId === accountId ? keys : undefined;
  } catch {
    return undefined;
  }
}

/** Forgets what this tab holds for `accountId` (the Lock button). */
export async function releaseTab(accountId: string): Promise<void> {
  try {
    const raw = sessionStorage.getItem(slot(accountId));
    sessionStorage.removeItem(slot(accountId));
    if (raw) {
      const { tab } = JSON.parse(raw) as Held;
      await idb("readwrite", (s) => s.delete(tab));
    }
  } catch {
    /* nothing held */
  }
}

/** Keys of tabs closed long ago are useless without their ciphertext; clear them out. */
function sweep() {
  idb("readwrite", (s) => {
    const req = s.openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      if (Date.now() - ((c.value as { at?: number }).at ?? 0) > DAY) c.delete();
      c.continue();
    };
  }).catch(() => {});
}
