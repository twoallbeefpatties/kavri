import type { Links } from "./links.js";
import type { Stop } from "./presence.js";
import type { Timer } from "./timers.js";
import type { Actor, Session, Timestamp, WorkContext } from "./types.js";

/** A stretch of time the person has decided on. It stands alone, so later uploads cannot change it. */
export interface TimeEntry extends Links {
  id: string;
  /** Deleted entries are kept, so the time they cover does not come back as a draft. */
  status: "accepted" | "deleted";
  actor: Actor;
  context: WorkContext;
  start: Timestamp;
  end: Timestamp;
  timeZone: string;
  /** The recording was wrong: it had to be merged, relabeled, moved, or deleted, or the time was added by hand. */
  corrected: boolean;
  /** Recorded time that was accepted by itself. It still gives way to time a person enters. */
  automatic?: boolean;
}

/** Recorded time that is not an entry yet. */
export type Draft = Pick<Session, "id" | "actor" | "context" | "start" | "end" | "timeZone"> & {
  source: "activity" | "timer";
  /** Its project needs review, so a person has to accept it. Otherwise that happens by itself. Missing from an older server. */
  toAccept?: boolean;
  /** What it is probably for. Nothing is linked until it is accepted. */
} & Links;

export interface Note {
  id: string;
  at: Timestamp;
  actor: Actor;
  text: string;
}

/** A git commit the person made. It says what the time went on, and is never counted as time. */
export interface Commit {
  /** The commit's own hash. */
  id: string;
  at: Timestamp;
  context: WorkContext;
  /** First line of its message. */
  subject: string;
}

/** Records that one device sent with a clock that ran ahead. */
export interface SetAside {
  device: string;
  count: number;
  /** First and last time they claim. */
  start: Timestamp;
  end: Timestamp;
  /** The furthest ahead that any of them was. */
  aheadMs: number;
}

/** What the server knows about a range of time. */
export interface Review {
  drafts: Draft[];
  entries: TimeEntry[];
  /** Timers that have not stopped, and what they are probably for. An older server leaves that out. */
  running: (Timer & Links & { toAccept?: boolean })[];
  notes: Note[];
  commits: Commit[];
  /** Records set aside because the device clock ran ahead. */
  rejected: number;
  /** The same records, by device. Missing from an older server. */
  setAside?: SetAside[];
  /** The person's idle time now. Missing from an older server. */
  idleMinutes?: number;
  /** The person's away limit now. Missing from an older server. */
  awayMinutes?: number;
  /** When nobody was at the person's computers, and when one saw them come back. Missing from an older server. */
  away?: Range[];
  returns?: Timestamp[];
  /** When recording stopped, and why. A server without this refuses marks that say so. */
  stops?: Stop[];
}

/** One line of a day: time still to review, or a decision already made. */
export type Item = ({ status: "draft" } & Draft) | TimeEntry;

/** Whether a person has to accept it. */
export const isWaiting = (item: Item): boolean => item.status === "draft" && item.toAccept !== false;

/** Time that was only recorded, so what a person enters takes its place. */
export const isRecorded = (item: Item): boolean => item.status === "draft" || item.automatic === true;

/** Few people work this long without a break. A guess, to be set by real use. */
export const LONG_MS = 5 * 3_600_000;

/**
 * Whether a person should look at this time, since it may have run on with nobody there. It says nothing about
 * whether the time counts. What a person decided on, and what agents did, is never questioned.
 */
export const isLong = (item: Item): boolean => item.actor.type === "person" && isRecorded(item) && item.end - item.start >= LONG_MS;

export interface Range {
  start: Timestamp;
  end: Timestamp;
}

/** Local midnight to local midnight, so days with a clock change are 23 or 25 hours. */
export function dayRange(date: Date): Range {
  const at = (days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
  return { start: at(0), end: at(1) };
}

export function itemsOf(review: Review): Item[] {
  const drafts = review.drafts.map((draft) => ({ ...draft, status: "draft" as const }));
  return [...drafts, ...review.entries].sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Counts only the part inside the day. Deleted time never counts. */
export function total(items: readonly Item[], day: Range): number {
  return items
    .filter((item) => item.status !== "deleted")
    .reduce((sum, item) => sum + Math.max(0, Math.min(item.end, day.end) - Math.max(item.start, day.start)), 0);
}

export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return ms > 0 ? "<1m" : "0m";
  const hours = Math.floor(minutes / 60);
  return hours === 0 ? `${minutes}m` : `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** Saved labels keep the host. Leaving out the usual one makes them easier to scan. */
export function shortKey(key: string): string {
  return key.replace(/^github\.com\//, "");
}

type Block = Pick<Draft, "actor" | "start" | "end">;

/**
 * The parts of each timer and session that no entry covers. A timer was started on purpose,
 * so it also takes the place of any session at the same time.
 */
export function draftsFrom(
  sessions: readonly Session[],
  entries: readonly TimeEntry[],
  timers: readonly Timer[] = [],
): Draft[] {
  const stopped = timers.flatMap((timer) =>
    timer.end === undefined ? [] : [{ ...timer, id: `timer:${timer.id}`, end: timer.end, source: "timer" as const }],
  );
  const timed = timers.map((timer) => ({ ...timer, end: timer.end ?? Infinity }));
  return [
    ...uncovered(stopped, entries),
    ...uncovered(
      sessions.map((session) => ({ ...session, source: "activity" as const })),
      [...entries, ...timed],
    ),
  ];
}

/** Goes by time, not session ID, because an ID changes when an earlier event arrives late. */
function uncovered(items: readonly Draft[], blocks: readonly Block[]): Draft[] {
  return items.flatMap(({ id, actor, context, start, end, timeZone, source, taskId }) => {
    let open = [{ start, end }];
    for (const entry of blocks) {
      if (!sameActor(entry.actor, actor)) continue;
      open = open.flatMap((part) => {
        if (entry.end <= part.start || entry.start >= part.end) return [part];
        return [
          { start: part.start, end: entry.start },
          { start: entry.end, end: part.end },
        ].filter((left) => left.end > left.start);
      });
    }
    return open
      .filter((part) => part.end > part.start)
      .map((part) => ({ id: `${id}@${part.start}`, actor, context, timeZone, source, ...(taskId && { taskId }), ...part }));
  });
}

export function sameActor(a: Actor, b: Actor): boolean {
  return a.type === "agent" ? b.type === "agent" && a.id === b.id : b.type === "person";
}
