/** What a secret looks like on disk. */
export interface Sealed {
  iv: string;
  data: string;
}

const text = new TextEncoder();
/** In parts, since what waits after days offline is more than a call can take at once. */
const toBase64 = (bytes: Uint8Array) => {
  let letters = "";
  for (let at = 0; at < bytes.length; at += 8192) letters += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(letters);
};
const fromBase64 = (value: string) => Uint8Array.from(atob(value), (letter) => letter.charCodeAt(0));

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/**
 * A key that the browser keeps and never gives out, not even to this extension, so the token cannot be read out of
 * the browser's storage. Whoever controls the browser itself can still use it.
 */
let known: Promise<CryptoKey> | undefined;
const keyOf = () =>
  (known ??= findKey().catch((error) => {
    known = undefined;
    throw error;
  }));

async function findKey(): Promise<CryptoKey> {
  const opening = indexedDB.open("kavri", 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore("keys");
  const base = await done(opening);
  try {
    const found = await done<CryptoKey | undefined>(base.transaction("keys").objectStore("keys").get("token"));
    if (found) return found;
    const made = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const store = base.transaction("keys", "readwrite").objectStore("keys");
    // Another start of the worker may have been faster, and its key has to stay.
    const first = await done<CryptoKey | undefined>(store.get("token"));
    if (!first) await done(store.put(made, "token"));
    return first ?? made;
  } finally {
    base.close();
  }
}

export async function seal(secret: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyOf(), text.encode(secret));
  return { iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
}

/** Undefined if the browser lost the key, such as after its data was cleared in part. Fails if it cannot tell right now. */
export async function unseal({ iv, data }: Sealed): Promise<string | undefined> {
  const key = await keyOf();
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv) }, key, fromBase64(data)));
  } catch {
    return undefined;
  }
}
