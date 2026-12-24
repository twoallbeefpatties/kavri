import { defaultSessionOptions, type NewMark, type Timer, type WorkContext } from "@tymora/core";
import type { State } from "./shared-state.js";

const MINUTE = 60_000;
/** A longer break than this starts a new stretch of work, for the reminder to start a timer. */
const BREAK_MS = 5 * MINUTE;
/** Away for this long while a timer runs is worth asking about, unless the person chose another idle time. */
const AWAY_MINUTES = defaultSessionOptions.idleTimeoutMs / MINUTE;

export interface TrackerOptions {
  state: { read(): State; update(change: Partial<State>): void };
  save: (mark: NewMark) => void;
  newId: () => string;
  now?: () => number;
  timeZone?: () => string;
}

type MarkBody = { kind: "start"; context: WorkContext; taskId?: string } | { kind: "stop" | "pause" } | { kind: "note"; text: string };

/** Timers, pauses, and how long the person has been working or away. */
export class Tracker {
  readonly #options: Required<TrackerOptions>;

  constructor(options: TrackerOptions) {
    this.#options = {
      now: Date.now,
      timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...options,
    };
  }

  get running(): Timer | undefined {
    return this.#state.running;
  }

  get paused(): boolean {
    return this.#state.paused;
  }

  /** Starting a timer stops the last one. Returns when it started. */
  start(context: WorkContext, at = this.#options.now(), taskId?: string): number {
    const work = { context, ...(taskId && { taskId }) };
    const { id, actor, timeZone } = this.#mark(at, { kind: "start", ...work });
    this.#update({ running: { id, actor, ...work, start: at, timeZone } });
    return at;
  }

  stop(at = this.#options.now()) {
    this.#mark(at, { kind: "stop" });
    this.#update({ running: undefined, freeSince: at });
  }

  note(text: string) {
    this.#mark(this.#options.now(), { kind: "note", text });
  }

  pause() {
    this.endSession();
    this.#update({ paused: true });
  }

  resume() {
    this.#update({ paused: false });
  }

  /** Automatic recording was turned off, so earlier work is not a reason to remind anyone. */
  becameManual() {
    this.endSession();
    this.#update({ paused: false, freeSince: this.#options.now() });
  }

  /** Activity was saved. */
  recorded() {
    if (!this.#state.recording) this.#update({ recording: true });
  }

  /** Without this, the server would carry a session across any break shorter than its idle time. */
  endSession() {
    if (!this.#state.recording) return;
    this.#mark(this.#options.now(), { kind: "pause" });
    this.#update({ recording: false });
  }

  /** Takes the server's answer, which includes timers started and stopped elsewhere. */
  sync(running: Timer | undefined) {
    const known = this.#state.running;
    if (known?.id !== running?.id || known?.start !== running?.start || known?.taskId !== running?.taskId) this.#update({ running });
  }

  /** The person is at work in this window right now. */
  working() {
    const now = this.#options.now();
    const { lastActive, activeSince } = this.#state;
    this.#update({ lastActive: now, activeSince: now - lastActive > BREAK_MS ? now : activeSince });
  }

  /**
   * When the person was last seen, if they have been away long enough to matter to the timer.
   * A timer started while they were away, such as from a phone, is left alone.
   */
  awaySince(idleMinutes = AWAY_MINUTES): number | undefined {
    const { running, lastActive } = this.#state;
    const away = this.#options.now() - lastActive;
    return running && running.start < lastActive && away >= idleMinutes * MINUTE ? lastActive : undefined;
  }

  /**
   * When this stretch of work began, if it has gone on this long with no timer. Said once per stretch.
   * @param busyUntil end of the latest time already recorded, so a timer never covers it twice
   */
  untimedSince(afterMinutes: number, busyUntil: number): number | undefined {
    const { running, activeSince, lastActive, freeSince, remindedAt } = this.#state;
    const now = this.#options.now();
    // Just woken from sleep, the last stretch of work is from before it.
    if (now - lastActive > BREAK_MS) return undefined;
    const since = Math.max(activeSince, freeSince, busyUntil);
    if (running || afterMinutes <= 0 || remindedAt >= since || now - since < afterMinutes * MINUTE) return undefined;
    this.#update({ remindedAt: now });
    return since;
  }

  get #state() {
    return this.#options.state.read();
  }

  #update(change: Partial<State>) {
    this.#options.state.update(change);
  }

  #mark(at: number, body: MarkBody): NewMark {
    const { newId, timeZone, save } = this.#options;
    const mark = { id: newId(), at, timeZone: timeZone(), actor: { type: "person" as const }, ...body };
    save(mark);
    return mark;
  }
}
