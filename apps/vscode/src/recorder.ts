import type { NewEvent, WorkContext } from "@tymora/core";

export const HEARTBEAT_MS = 60_000;

export interface WindowState {
  focused: boolean;
  /** VS Code's own signal: recent keyboard or mouse input anywhere in the window. */
  active: boolean;
}

export interface RecorderOptions {
  /** The repo and branch to record, or undefined if nothing should be. */
  context: () => WorkContext | undefined;
  save: (event: NewEvent) => void;
  /** Called whenever the person is seen working, also when nothing is recorded. */
  working?: () => void;
  newId: () => string;
  now?: () => number;
  timeZone?: () => string;
}

/**
 * Decides when the person is working in this window.
 * Only the focused window records, so two open repos never compete for the same minute.
 */
export class Recorder {
  readonly #options: Required<RecorderOptions>;
  #window: WindowState = { focused: false, active: false };
  #last: WorkContext | undefined;
  #lastTick: number;

  constructor(options: RecorderOptions) {
    this.#options = {
      now: Date.now,
      working: () => {},
      timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...options,
    };
    this.#lastTick = this.#options.now();
  }

  /** Coming to this window, or back to the keyboard, is recorded at once so switches are exact. */
  windowChanged(state: WindowState) {
    const before = this.#window;
    this.#window = { focused: state.focused, active: state.active };
    if (state.focused && (!before.focused || (state.active && !before.active))) this.#record();
  }

  contextChanged() {
    if (!this.#working()) return;
    const context = this.#options.context();
    if (context && (context.key !== this.#last?.key || context.branch !== this.#last.branch)) this.#record();
  }

  /** Records this moment, so time is exact up to a pause and from the end of one. */
  recordNow() {
    if (this.#working()) this.#record();
  }

  /** Call every HEARTBEAT_MS. */
  tick() {
    const now = this.#options.now();
    // A late tick means the computer slept, so "active" is left over from before.
    const slept = now - this.#lastTick > 2 * HEARTBEAT_MS;
    this.#lastTick = now;
    if (this.#working() && !slept) this.#record();
  }

  #working() {
    return this.#window.focused && this.#window.active;
  }

  #record() {
    this.#options.working();
    const context = this.#options.context();
    if (!context) return;
    this.#last = context;
    this.#options.save({
      id: this.#options.newId(),
      at: this.#options.now(),
      timeZone: this.#options.timeZone(),
      actor: { type: "person" },
      context,
    });
  }
}
