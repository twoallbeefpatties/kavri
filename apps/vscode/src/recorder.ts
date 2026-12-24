import type { NewEvent, WorkContext } from "@kavri/core";

export const HEARTBEAT_MS = 60_000;
/** Input is looked up once a minute, so someone at work can seem quiet for this long. */
const RECENT_MS = 2 * HEARTBEAT_MS;

export interface WindowState {
  focused: boolean;
  /** VS Code's own signal: a recent click or key in the window, or a task that has shown progress since then. */
  active: boolean;
}

export interface RecorderOptions {
  /** The repo and branch to record, or undefined if nothing should be. */
  context: () => WorkContext | undefined;
  save: (event: NewEvent) => void;
  /** Called whenever the person is seen working, also when nothing is recorded. */
  working?: (at: number) => void;
  /** When the computer last had input, as last looked up. Undefined if it does not tell. */
  lastInput?: () => number | undefined;
  newId: () => string;
  now?: () => number;
  timeZone?: () => string;
}

/**
 * Decides when the person is working in this window.
 * Only the focused window records, so two open repos never compete for the same minute.
 * The computer's own last input decides if it is known, since VS Code misses scrolling and counts tasks that run by
 * themselves. Without it, VS Code's signal has to do.
 */
export class Recorder {
  readonly #options: Required<RecorderOptions>;
  #window: WindowState = { focused: false, active: false };
  #focusedAt = 0;
  #last: WorkContext | undefined;
  #lastAt = 0;
  #lastTick: number;

  constructor(options: RecorderOptions) {
    this.#options = {
      now: Date.now,
      working: () => {},
      lastInput: () => undefined,
      timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...options,
    };
    this.#lastTick = this.#options.now();
  }

  /** Coming to this window, leaving it, and going back to the keyboard are recorded at once so switches are exact. */
  windowChanged(state: WindowState) {
    const before = this.#window;
    this.#window = { focused: state.focused, active: state.active };
    if (before.focused && !state.focused) this.#recordInput();
    if (state.focused && !before.focused) this.#focusedAt = this.#options.now();
    // An app or agent can bring a window to the front with nobody there.
    if (this.#options.lastInput() !== undefined && !this.#working()) return;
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
    if (!this.#window.focused) return;
    if (this.#options.lastInput() !== undefined) this.#recordInput();
    else if (this.#window.active && !slept) this.#record();
  }

  /** The moment of the last input, not of now, so a session ends when the person stopped. */
  #recordInput() {
    const input = this.#options.lastInput();
    if (input !== undefined && input > Math.max(this.#lastAt, this.#focusedAt)) this.#record(input);
  }

  #working() {
    const input = this.#options.lastInput();
    return this.#window.focused && (input === undefined ? this.#window.active : this.#options.now() - input < RECENT_MS);
  }

  #record(at = this.#options.now()) {
    this.#lastAt = at;
    this.#options.working(at);
    const context = this.#options.context();
    if (!context) return;
    this.#last = context;
    this.#options.save({
      id: this.#options.newId(),
      at,
      timeZone: this.#options.timeZone(),
      actor: { type: "person" },
      context,
    });
  }
}
