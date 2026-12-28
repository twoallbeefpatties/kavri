import { newTrackerState, Tracker, type NewEvent, type NewMark, type TrackerState } from "@kavri/core";

const MINUTE = 60_000;
/** Input is looked up once a minute, so someone at work can seem quiet for this long. */
const RECENT_MS = 2 * MINUTE;

/** What has to outlive the worker, which the browser stops whenever it has nothing to do. */
export interface Watched {
  tracker: TrackerState;
  /** The label of the page in front, if it is recorded, and since when. */
  label?: string | undefined;
  since: number;
  recordedAt: number;
}

export const newWatched: Readonly<Watched> = { tracker: newTrackerState, since: 0, recordedAt: 0 };

export interface Look {
  at: number;
  /** The label of the page in front of the person, if the browser has focus and the site was chosen. */
  label: string | undefined;
  /** When the computer last had input. Undefined if that is not known. */
  input: number | undefined;
  /** The first look since the browser started. */
  first: boolean;
  /** The look that comes once a minute, rather than one after switching tabs or windows. */
  minute: boolean;
}

export interface WatchOptions {
  newId: () => string;
  timeZone: () => string;
  /** The server knows about being away, and takes the reason that recording stopped. An older one refuses them. */
  reportsAway: boolean;
  reportsStops: boolean;
  /** The person's idle time. */
  idleMs: number;
}

export interface Watching {
  watched: Watched;
  events: NewEvent[];
  marks: NewMark[];
}

/**
 * The same rules as in VS Code: a page counts while it is in front and the person used the computer since.
 * Coming to a page and leaving it are recorded at once, so switches are exact.
 */
export function watch(before: Watched, look: Look, options: WatchOptions): Watching {
  const { at, label, input, first, minute } = look;
  const { state, tracker, events, marks } = follow(before, at, options);
  let { recordedAt, since } = before;
  // Whatever was in front when the browser closed is not in front now.
  const last = first ? undefined : before.label;

  const record = (key: string, time: number) => {
    recordedAt = time;
    tracker.working(time);
    tracker.recorded();
    events.push({ id: options.newId(), at: time, timeZone: options.timeZone(), actor: { type: "person" }, context: { key } });
  };
  /** The moment of the last input, not of now, so a session ends when the person stopped. */
  const recordInput = (key: string) => {
    // Just before the next page, or the two would be at the same moment and nothing would say which came first.
    const time = input === undefined ? undefined : label === last || label === undefined ? input : Math.min(input, at - 1);
    if (time !== undefined && time > Math.max(recordedAt, since)) record(key, time);
  };

  if (input !== undefined) tracker.observe(input, first);
  if (last !== undefined && (label !== last || minute)) recordInput(last);
  if (label !== last) {
    since = at;
    // A page can come to the front with nobody there.
    if (label !== undefined && input !== undefined && at - input < RECENT_MS) record(label, at);
  }
  return { watched: { tracker: state(), label, since, recordedAt }, events, marks };
}

/**
 * Recording was paused, or the site in front is no longer recorded.
 * Without a mark, the server would carry the session across a break. One long after the last activity could only
 * cut work that another device recorded, so it is left out.
 */
export function endWatch(before: Watched, at: number, options: WatchOptions, paused: boolean, { minutes, why = "paused" }: { minutes?: number | undefined; why?: "paused" | "manual" } = {}): Watching {
  const { state, tracker, events, marks } = follow(before, at, options);
  const recent = at - before.recordedAt <= options.idleMs;
  if (recent) tracker.endSession(why);
  const pausedUntil = paused && minutes !== undefined ? at + minutes * MINUTE : undefined;
  return { watched: { ...before, tracker: { ...state(), recording: false, paused, pausedUntil }, label: undefined }, events, marks };
}

/** A pause for a set time ends by itself. */
export const isPaused = ({ tracker: { paused, pausedUntil } }: Watched, at: number) => paused && (pausedUntil === undefined || at < pausedUntil);

/** Whatever the person does with timers, notes, and gaps. */
export function act(before: Watched, at: number, options: WatchOptions, work: (tracker: Tracker) => void): Watching {
  const { state, tracker, events, marks } = follow(before, at, options);
  work(tracker);
  return { watched: { ...before, tracker: state() }, events, marks };
}

function follow(before: Watched, at: number, options: WatchOptions) {
  let state = before.tracker;
  const events: NewEvent[] = [];
  const marks: NewMark[] = [];
  const tracker = new Tracker({
    state: { read: () => state, update: (change) => void (state = { ...state, ...change }) },
    save: (mark) => marks.push(mark),
    newId: options.newId,
    timeZone: options.timeZone,
    now: () => at,
    reportsAway: () => options.reportsAway,
    reportsStops: () => options.reportsStops,
    reportsClosed: () => false,
  });
  return { state: () => state, tracker, events, marks };
}
