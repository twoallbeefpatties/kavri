import type { Queue } from "@kavri/core";
import { newPair, openWith, sealFor, type Pair } from "./sealed.js";
import { randomUUID } from "node:crypto";
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

interface Item {
  id: string;
  at: number;
}

/** Keeps the private keys of a queue, encrypted by the system. Reading one that is not there gives undefined. */
export interface KeyStore {
  read(id: string): PromiseLike<string | undefined>;
  write(id: string, secret: string): PromiseLike<void>;
}

/**
 * One small file per record. Every window or command shares the folder, and any of them may
 * upload any record, so nothing needs a lock and a closed window leaves nothing behind.
 *
 * Once `protect` was called, records are encrypted for a public key that is in the folder. So one can always be saved,
 * also while the keychain with the private key is locked, and only whoever can open that can read them.
 */
export class DiskQueue<T extends Item> implements Queue<T> {
  readonly #waiting: string;
  readonly #refused: string;
  readonly #publicKey: string;
  readonly #plain: boolean;
  #keys: KeyStore | undefined;
  /** Private keys that were read, by ID. */
  readonly #known = new Map<string, string>();

  /** @param plain for whoever has a token but no keychain, such as a script: what it saves is not encrypted */
  constructor(folder: string, { plain = false } = {}) {
    this.#plain = plain;
    this.#waiting = join(folder, "waiting");
    this.#refused = join(folder, "refused");
    this.#publicKey = join(folder, "queue-key.json");
  }

  /** Where to find the private keys, for a queue that may be encrypted. */
  useKeys(keys: KeyStore) {
    this.#keys = keys;
  }

  /** Encrypts what waits, and everything from now on. Fails if the keys cannot be kept, and then nothing changes. */
  async protect(keys: KeyStore) {
    this.useKeys(keys);
    const now = await this.#readPublicKey();
    // Another computer may share this folder, as with a remote VS Code window. Each has keys of its own.
    if (!now || (await this.#privateKey(now.id)) === undefined) {
      const { privateKey, ...pair } = newPair();
      await keys.write(pair.id, privateKey);
      if ((await keys.read(pair.id)) !== privateKey) throw new Error("The key for waiting records could not be kept");
      this.#known.set(pair.id, privateKey);
      const part = `${this.#publicKey}.${pair.id}.tmp`;
      await writeFile(part, JSON.stringify(pair), { mode: 0o600 });
      await patiently(() => rename(part, this.#publicKey));
    }
    for (const folder of [this.#waiting, this.#refused]) {
      for (const name of (await list(folder)).filter(isPlain)) {
        const item = parse<T>((await ignoreMissing(patiently(() => readFile(join(folder, name), "utf8")))) ?? "");
        // If another window uploads it meanwhile, it is sent twice, which is safe.
        if (item && nameOf(item) === stem(name)) await this.#write(folder, item).then(() => patiently(() => rm(join(folder, name), { force: true })));
      }
    }
  }

  /** New records are no longer encrypted. Those that are can still be read with their key. */
  async unprotect() {
    await rm(this.#publicKey, { force: true });
  }

  async #readPublicKey(): Promise<Omit<Pair, "privateKey"> | undefined> {
    const text = await ignoreMissing(patiently(() => readFile(this.#publicKey, "utf8")));
    try {
      const pair = JSON.parse(text ?? "");
      return typeof pair?.id === "string" && typeof pair.publicKey === "string" ? pair : undefined;
    } catch {
      // Missing or damaged, such as after a power loss. A record is then saved without it, until `protect` makes another.
      return undefined;
    }
  }

  async #privateKey(id: string): Promise<string | undefined> {
    const known = this.#known.get(id) ?? (await this.#keys?.read(id));
    if (known !== undefined) this.#known.set(id, known);
    return known;
  }

  async open() {
    await mkdir(this.#waiting, { recursive: true, mode: 0o700 });
    await mkdir(this.#refused, { recursive: true, mode: 0o700 });
  }

  async add(item: T) {
    await this.#write(this.#waiting, item);
  }

  async #write(folder: string, item: T) {
    const pair = this.#plain ? undefined : await this.#readPublicKey();
    const text = JSON.stringify(item);
    const path = join(folder, nameOf(item) + (pair ? `.${pair.id}.sealed` : ".json"));
    // Renaming is atomic, so another window never reads half a record.
    // Two windows can write the same record, when both encrypt what waited before.
    const part = `${path}.${randomUUID()}.tmp`;
    await writeFile(part, pair ? sealFor(pair.publicKey, text, nameOf(item)) : text, { mode: 0o600 });
    try {
      await patiently(() => rename(part, path));
    } catch (error) {
      await rm(part, { force: true }).catch(() => {});
      // The name says which record it is, so one that is there already is this one, written by another window.
      if (!(await access(path).then(() => true, () => false))) throw error;
    }
  }

  /** Which key a record needs. Undefined if it is not encrypted, or false if the key is not here now. */
  async #keyFor(name: string): Promise<string | undefined | false> {
    return isPlain(name) ? undefined : ((await this.#privateKey(name.split(".").at(-2)!)) ?? false);
  }

  async peek(limit: number): Promise<T[]> {
    const items: T[] = [];
    for (const name of await list(this.#waiting)) {
      if (items.length === limit) break;
      const key = await this.#keyFor(name);
      // It stays, for when the keychain is open or the computer that has the key is back.
      if (key === false) continue;
      const file = await ignoreMissing(readFile(join(this.#waiting, name), "utf8"));
      if (file === undefined) continue;
      const item = parse<T>(key === undefined ? file : openWith(key, file, stem(name)));
      // The name must match, or the record could not be removed after its upload.
      if (item && nameOf(item) === stem(name)) items.push(item);
      else await this.#moveAside(name);
    }
    return items;
  }

  async remove(items: readonly T[]) {
    const gone = new Set(items.map(nameOf));
    for (const name of await list(this.#waiting)) if (gone.has(stem(name))) await rm(join(this.#waiting, name), { force: true });
  }

  async setAside(item: T) {
    for (const name of await list(this.#waiting)) if (stem(name) === nameOf(item)) await this.#moveAside(name);
  }

  async retryRefused(): Promise<number> {
    const names = await list(this.#refused);
    for (const name of names) await ignoreMissing(rename(join(this.#refused, name), join(this.#waiting, name)));
    return names.length;
  }

  /** `locked` ones wait too, but for their key. */
  async counts() {
    let [waiting, locked] = [0, 0];
    for (const name of await list(this.#waiting)) (await this.#keyFor(name)) === false ? locked++ : waiting++;
    return { waiting, locked, refused: (await list(this.#refused)).length };
  }

  async #moveAside(name: string) {
    await ignoreMissing(rename(join(this.#waiting, name), join(this.#refused, name)));
  }
}

/** Starts with the time, so sorting by name puts the oldest first. */
const nameOf = (item: Item) => `${String(item.at).padStart(16, "0")}-${item.id}`;
/** The part of a file's name that says which record it is. After it comes how it is written. */
const stem = (name: string) => name.replace(/\.json$|\.[^.]+\.sealed$/, "");
const isPlain = (name: string) => name.endsWith(".json");

async function list(folder: string) {
  return (await readdir(folder)).filter((name) => /\.(json|sealed)$/.test(name)).sort();
}

function parse<T>(text: string | undefined): T | undefined {
  if (text === undefined) return undefined;
  try {
    const value = JSON.parse(text);
    return typeof value?.id === "string" && typeof value.at === "number" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Another window may have uploaded the same record first. */
async function ignoreMissing<T>(work: Promise<T>): Promise<T | undefined> {
  try {
    return await work;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

const IN_USE = new Set(["EPERM", "EACCES", "EBUSY"]);
/** Windows refuses to touch a file for the moment that another window is replacing or deleting it. */
async function patiently<T>(work: () => Promise<T>): Promise<T> {
  for (let wait = 5; ; wait *= 2) {
    try {
      return await work();
    } catch (error) {
      if (wait > 160 || !IN_USE.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}
