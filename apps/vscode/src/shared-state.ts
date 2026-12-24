import { newTrackerState, type TrackerState } from "@kavri/core";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * A small file, read each time it is needed. VS Code's own storage does not tell other
 * windows about changes. The window in use writes, and each window once a minute, so they hardly ever compete.
 */
export class SharedState {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  read(): TrackerState {
    try {
      return { ...newTrackerState, ...JSON.parse(readFileSync(this.#path, "utf8")) };
    } catch {
      // Missing at first. If it is damaged, starting over loses no recorded time.
      return { ...newTrackerState };
    }
  }

  update(change: Partial<TrackerState>) {
    const text = JSON.stringify({ ...this.read(), ...change });
    mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
    // Renaming is atomic, so another window never reads half a file.
    writeFileSync(`${this.#path}.${process.pid}.tmp`, text, { mode: 0o600 });
    renameSync(`${this.#path}.${process.pid}.tmp`, this.#path);
  }
}
