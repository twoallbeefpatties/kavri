import type { Timer } from "@tymora/core";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** What every VS Code window on this device has to agree on. */
export interface State {
  paused: boolean;
  /** Activity was saved since recording was last paused, so there is a session to end. */
  recording: boolean;
  /** The person's timer as far as this device knows. The server's answer replaces it. */
  running?: Timer | undefined;
  /** When a timer last stopped here, or manual mode began. */
  freeSince: number;
  /** When the person last came back from a break, and when they were last seen working. */
  activeSince: number;
  lastActive: number;
  /** When the reminder to start a timer was last shown. */
  remindedAt: number;
}

const initial: State = {
  paused: false,
  recording: false,
  freeSince: 0,
  activeSince: 0,
  lastActive: 0,
  remindedAt: 0,
};

/**
 * A small file, read each time it is needed. VS Code's own storage does not tell other
 * windows about changes. Only the window in use writes, so windows do not compete.
 */
export class SharedState {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  read(): State {
    try {
      return { ...initial, ...JSON.parse(readFileSync(this.#path, "utf8")) };
    } catch {
      // Missing at first. If it is damaged, starting over loses no recorded time.
      return { ...initial };
    }
  }

  update(change: Partial<State>) {
    const text = JSON.stringify({ ...this.read(), ...change });
    mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
    // Renaming is atomic, so another window never reads half a file.
    writeFileSync(`${this.#path}.${process.pid}.tmp`, text, { mode: 0o600 });
    renameSync(`${this.#path}.${process.pid}.tmp`, this.#path);
  }
}
