import type { EventQueue, NewEvent } from "@tymora/core";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * One small file per event. Every VS Code window shares the folder, and any of them may
 * upload any event, so nothing needs a lock and a closed window leaves nothing behind.
 */
export class DiskQueue implements EventQueue {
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

  async add(event: NewEvent) {
    const path = join(this.#waiting, fileName(event));
    // Renaming is atomic, so another window never reads half an event.
    await writeFile(`${path}.tmp`, JSON.stringify(event), { mode: 0o600 });
    await rename(`${path}.tmp`, path);
  }

  async peek(limit: number): Promise<NewEvent[]> {
    const events: NewEvent[] = [];
    for (const name of await list(this.#waiting)) {
      if (events.length === limit) break;
      const text = await ignoreMissing(readFile(join(this.#waiting, name), "utf8"));
      if (text === undefined) continue;
      const event = parse(text);
      // The name must match, or the event could not be removed after its upload.
      if (event && fileName(event) === name) events.push(event);
      else await this.#moveAside(name);
    }
    return events;
  }

  async remove(events: readonly NewEvent[]) {
    for (const event of events) await rm(join(this.#waiting, fileName(event)), { force: true });
  }

  async setAside(event: NewEvent) {
    await this.#moveAside(fileName(event));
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
function fileName(event: NewEvent) {
  return `${String(event.at).padStart(16, "0")}-${event.id}.json`;
}

async function list(folder: string) {
  return (await readdir(folder)).filter((name) => name.endsWith(".json")).sort();
}

function parse(text: string): NewEvent | undefined {
  try {
    const value = JSON.parse(text);
    return typeof value?.id === "string" && typeof value.at === "number" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Another window may have uploaded the same event first. */
async function ignoreMissing<T>(work: Promise<T>): Promise<T | undefined> {
  try {
    return await work;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
