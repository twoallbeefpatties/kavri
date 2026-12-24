import type { Timer } from "./timers.js";
import type { Actor, Session, Timestamp, WorkContext } from "./types.js";

/** A stretch of time the person has decided on. It stands alone, so later uploads cannot change it. */
export interface TimeEntry {
  id: string;
  /** Deleted entries are kept, so the time they cover does not come back as a draft. */
  status: "accepted" | "deleted";
  actor: Actor;
  context: WorkContext;
  start: Timestamp;
  end: Timestamp;
  timeZone: string;
  /** The draft was wrong and had to be merged, relabeled, or deleted. */
  corrected: boolean;
}

/** Recorded time that nobody has decided on yet. */
export type Draft = Pick<Session, "id" | "actor" | "context" | "start" | "end" | "timeZone"> & {
  source: "activity" | "timer";
};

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
  return items.flatMap(({ id, actor, context, start, end, timeZone, source }) => {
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
      .map((part) => ({ id: `${id}@${part.start}`, actor, context, timeZone, source, ...part }));
  });
}

export function sameActor(a: Actor, b: Actor): boolean {
  return a.type === "agent" ? b.type === "agent" && a.id === b.id : b.type === "person";
}
