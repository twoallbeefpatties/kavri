import { SHORT_SILENCE_MS, WATCH_MS } from "./presence.js";
import { defaultSessionOptions } from "./sessions.js";
import type { NewMark, Timer } from "./timers.js";
import type { Range } from "./review.js";
import type { WorkContext } from "./types.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A longer break than this starts a new stretch of work, for the reminder to start a timer. */
const BREAK_MS = 5 * MINUTE;
/** Looking up the last input this late means that the computer slept, or that no window was open. */
const HOLE_MS = 2.5 * MINUTE;
/** Away for this long while a timer runs is worth asking about, unless the person chose another idle time. */
const AWAY_MINUTES = defaultSessionOptions.idleTimeoutMs / MINUTE;

/** What a tracker remembers. On one device, every VS Code window has to agree on it. */
export interface TrackerState {
  paused: boolean;
  /** When a pause ends by itself. Missing for one that lasts until the person resumes. */
  pausedUntil?: number | undefined;
  /** When a pause without an end began, until the person was reminded of it. */
  pausedAt?: number | undefined;
  /** Gaps the person decided on here, so they are not asked about again. */
  settled?: Range[] | undefined;
  /** Activity was saved since recording was last paused, so there is a session to end. */
  recording: boolean;
  /** The person's timer as far as this device knows. The server's answer replaces it. */
  running?: Timer | undefined;
  /** When a timer last stopped here, or manual mode began. */
  freeSince: number;
  /** When the person last came back from a break, and when they were last seen working. */
  activeSince: number;
  lastActive: number;
  /** When this computer last had input, when that was last looked up, and since when it was looked up without a hole. */
  lastInput: number;
  lookedAt: number;
  watchedSince: number;
  /** The server was told that nobody has been here since `lastInput`. */
  away: boolean;
  /** A long break while a timer ran, until the person was asked about it. */
  lastBreak?: { from: number; to: number } | undefined;
  /** When the reminder to start a timer was last shown. */
  remindedAt: number;
}

export const newTrackerState: Readonly<TrackerState> = {
  paused: false,
  recording: false,
  freeSince: 0,
  activeSince: 0,
  lastActive: 0,
  lastInput: 0,
  lookedAt: 0,
  watchedSince: 0,
  away: false,
  remindedAt: 0,
};

export interface TrackerOptions {
  state: { read(): TrackerState; update(change: Partial<TrackerState>): void };
  save: (mark: NewMark) => void;
  newId: () => string;
  /** The person's idle time, once known. */
  idleMinutes?: () => number | undefined;
  /** Whether the server knows about being away. An older one would refuse it. */
  reportsAway?: () => boolean;
  /** Whether the server takes the reason that recording stopped. */
  reportsStops?: () => boolean;
  /** Whether to say that VS Code was closed. A browser does not, since work goes on without it. */
  reportsClosed?: () => boolean;
  now?: () => number;
  timeZone?: () => string;
}

type StopWhy = "paused" | "manual" | "skipped";
type MarkBody = { kind: "start"; context: WorkContext; taskId?: string } | { kind: "stop"; started?: number } | { kind: "away" | "back" | "closed" } | { kind: "pause"; reason?: StopWhy } | { kind: "note"; text: string };

/** Timers, pauses, and how long the person has been working or away. */
export class Tracker {
  readonly #options: Required<TrackerOptions>;

  constructor(options: TrackerOptions) {
    this.#options = {
      idleMinutes: () => undefined,
      reportsAway: () => false,
      reportsStops: () => false,
      reportsClosed: options.reportsStops ?? (() => false),
      now: Date.now,
      timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...options,
    };
  }

  get running(): Timer | undefined {
    return this.#state.running;
  }

  get paused(): boolean {
    const { paused, pausedUntil } = this.#state;
    return paused && (pausedUntil === undefined || this.#options.now() < pausedUntil);
  }

  get pausedUntil(): number | undefined {
    return this.paused ? this.#state.pausedUntil : undefined;
  }

  get settled(): readonly Range[] {
    return this.#state.settled ?? [];
  }

  /** Starting a timer stops the last one. Returns when it started. */
  start(context: WorkContext, at = this.#options.now(), taskId?: string): number {
    const work = { context, ...(taskId && { taskId }) };
    const { id, actor, timeZone } = this.#mark(at, { kind: "start", ...work });
    this.#update({ running: { id, actor, ...work, start: at, timeZone } });
    return at;
  }

  stop(at = this.#options.now()) {
    const { running } = this.#state;
    this.#mark(at, { kind: "stop", ...(running && { started: running.start }) });
    this.#update({ running: undefined, freeSince: at });
  }

  note(text: string) {
    this.#mark(this.#options.now(), { kind: "note", text });
  }

  /** @param minutes how long, or until the person resumes */
  pause(minutes?: number) {
    this.endSession("paused");
    const now = this.#options.now();
    const timed = minutes !== undefined;
    this.#update({ paused: true, pausedUntil: timed ? now + minutes * MINUTE : undefined, pausedAt: timed ? undefined : now });
  }

  resume() {
    this.#update({ paused: false, pausedUntil: undefined, pausedAt: undefined });
  }

  /** Whether the person has worked this long with recording paused, so they may have forgotten. Said once per pause. */
  forgotPause(afterMinutes: number): boolean {
    const { pausedAt, activeSince, lastActive } = this.#state;
    const now = this.#options.now();
    if (!this.paused || pausedAt === undefined || now - lastActive > BREAK_MS) return false;
    if (now - Math.max(pausedAt, activeSince) < afterMinutes * MINUTE) return false;
    this.#update({ pausedAt: undefined });
    return true;
  }

  /**
   * Counts a stretch that is over as a timer, without touching one that runs now. It keeps clear of both ends, since a
   * timer that starts or stops at that very moment could otherwise end this one, or be ended by it.
   */
  add({ start, end }: Range, context: WorkContext, taskId?: string) {
    this.#mark(start + 1, { kind: "start", context, ...(taskId && { taskId }) });
    this.#mark(end - 1, { kind: "stop", started: start + 1 });
  }

  /** The person said what a gap was, or that it was nothing. */
  settle(gap: Range) {
    this.#update({ settled: [...this.settled.filter(({ end }) => end > this.#options.now() - DAY), gap] });
  }

  /** Automatic recording was turned off, so earlier work is not a reason to remind anyone. */
  becameManual() {
    this.endSession("manual");
    this.#update({ paused: false, pausedUntil: undefined, pausedAt: undefined, freeSince: this.#options.now() });
  }

  /** Activity was saved. */
  recorded() {
    if (!this.#state.recording) this.#update({ recording: true });
  }

  /** Without this, the server would carry a session across any break shorter than its idle time. */
  endSession(reason: StopWhy) {
    if (!this.#state.recording) return;
    this.#mark(this.#options.now(), { kind: "pause", ...(this.#options.reportsStops() && { reason }) });
    this.#update({ recording: false });
  }

  /** Takes the server's answer, which includes timers started and stopped elsewhere. */
  sync(running: Timer | undefined) {
    const known = this.#state.running;
    if (known?.id !== running?.id || known?.start !== running?.start || known?.taskId !== running?.taskId) this.#update({ running });
  }

  /** The person is at work in this window right now. */
  working(at = this.#options.now()) {
    const { lastActive, activeSince, watchedSince } = this.#state;
    const silence = at - lastActive;
    // Says the computer was in use elsewhere, unless it also said away.
    if (silence > SHORT_SILENCE_MS && watchedSince > 0 && watchedSince <= lastActive) this.#report("back", at);
    this.#update({ ...this.#breakBefore(at), lastActive: Math.max(at, lastActive), activeSince: silence > BREAK_MS ? at : activeSince });
  }

  /**
   * Takes the time of the last input on this computer, in any app. Call it once a minute, from every window.
   * @param first whether this window looks for the first time, so it cannot tell sleep from VS Code being closed
   */
  observe(input: number, first: boolean) {
    const now = this.#options.now();
    const { lastInput, lookedAt, away } = this.#state;
    if (first && now - lookedAt > HOLE_MS) {
      if (lookedAt > 0 && this.#options.reportsClosed()) this.#report("closed", lookedAt);
      this.#update({ ...this.#breakBefore(input), lastInput: input, lookedAt: now, watchedSince: now, away: false });
      return;
    }
    // Two looks at the same input can differ a little.
    const returned = input > lastInput + 1000;
    const gone = (returned ? input : now) - lastInput >= SHORT_SILENCE_MS;
    if (gone && !away) this.#report("away", lastInput);
    if (gone && returned) this.#report("back", input);
    this.#update({ ...(returned && { ...this.#breakBefore(input), lastInput: input }), lookedAt: now, away: gone && !returned });
  }

  /** The person went away long enough to ask about while the timer ran, and is back. Given once. */
  takeBreak(): { from: number; to: number } | undefined {
    const { lastBreak, running } = this.#state;
    if (!lastBreak) return undefined;
    this.#update({ lastBreak: undefined });
    return running && running.start < lastBreak.from ? lastBreak : undefined;
  }

  #breakBefore(at: number): Partial<TrackerState> {
    const { lastActive, lastInput, running } = this.#state;
    const from = Math.max(lastActive, lastInput);
    const long = at - from >= (this.#options.idleMinutes() ?? AWAY_MINUTES) * MINUTE;
    return running && running.start < from && long ? { lastBreak: { from, to: at } } : {};
  }

  /** Only soon after recorded activity. The rest of the day is not the server's business. */
  #report(kind: "away" | "back" | "closed", at: number) {
    const { recording, lastActive } = this.#state;
    if (recording && at - lastActive <= WATCH_MS && this.#options.reportsAway()) this.#mark(at, { kind });
  }

  /**
   * When the person was last seen, if they have been away long enough to matter to the timer.
   * A timer started while they were away, such as from a phone, is left alone.
   */
  awaySince(): number | undefined {
    const { running, lastActive, lastInput } = this.#state;
    const seen = Math.max(lastActive, lastInput);
    const away = this.#options.now() - seen;
    return running && running.start < seen && away >= (this.#options.idleMinutes() ?? AWAY_MINUTES) * MINUTE ? seen : undefined;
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

  #update(change: Partial<TrackerState>) {
    this.#options.state.update(change);
  }

  #mark(at: number, body: MarkBody): NewMark {
    const { newId, timeZone, save } = this.#options;
    const mark = { id: newId(), at, timeZone: timeZone(), actor: { type: "person" as const }, ...body };
    save(mark);
    return mark;
  }
}
