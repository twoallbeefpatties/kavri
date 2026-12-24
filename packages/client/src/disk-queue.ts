import type { Queue } from "@tymora/core";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

interface Item {
  id: string;
  at: number;
}

/**
 * One small file per record. Every window or command shares the folder, and any of them may
 * upload any record, so nothing needs a lock and a closed window leaves nothing behind.
 */
export class DiskQueue<T extends Item> implements Queue<T> {
  readonly #waiting: string;
  readonly #refused: string;

  constructor(folder: string) {
    this.#waiting = join(folder, "waiting");
    this.#refused = join(folder, "refused");
  }

  async open() {
    await mkdir(this.#waiting, { recursive: true, mode: 0o700 });
    await mkdir(this.#refused, { recursive: true, mode: 0o700 });
  }

  async add(item: T) {
    const path = join(this.#waiting, fileName(item));
    // Renaming is atomic, so another window never reads half a record.
    await writeFile(`${path}.tmp`, JSON.stringify(item), { mode: 0o600 });
    await rename(`${path}.tmp`, path);
  }

  async peek(limit: number): Promise<T[]> {
    const items: T[] = [];
    for (const name of await list(this.#waiting)) {
      if (items.length === limit) break;
      const text = await ignoreMissing(readFile(join(this.#waiting, name), "utf8"));
      if (text === undefined) continue;
      const item = parse<T>(text);
      // The name must match, or the record could not be removed after its upload.
      if (item && fileName(item) === name) items.push(item);
      else await this.#moveAside(name);
    }
    return items;
  }

  async remove(items: readonly T[]) {
    for (const item of items) await rm(join(this.#waiting, fileName(item)), { force: true });
  }

  async setAside(item: T) {
    await this.#moveAside(fileName(item));
  }

  async retryRefused(): Promise<number> {
    const names = await list(this.#refused);
    for (const name of names) await ignoreMissing(rename(join(this.#refused, name), join(this.#waiting, name)));
    return names.length;
  }

  async counts() {
    return { waiting: (await list(this.#waiting)).length, refused: (await list(this.#refused)).length };
  }

  async #moveAside(name: string) {
    await ignoreMissing(rename(join(this.#waiting, name), join(this.#refused, name)));
  }
}

/** Starts with the time, so sorting by name puts the oldest first. */
function fileName(item: Item) {
  return `${String(item.at).padStart(16, "0")}-${item.id}.json`;
}

async function list(folder: string) {
  return (await readdir(folder)).filter((name) => name.endsWith(".json")).sort();
}

function parse<T>(text: string): T | undefined {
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
