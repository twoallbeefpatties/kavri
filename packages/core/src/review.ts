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
export type Draft = Pick<Session, "id" | "actor" | "context" | "start" | "end" | "timeZone">;

/**
 * The parts of each session that no entry covers.
 * Goes by time, not session ID, because an ID changes when an earlier event arrives late.
 */
export function draftsFrom(sessions: readonly Session[], entries: readonly TimeEntry[]): Draft[] {
  return sessions.flatMap(({ id, actor, context, start, end, timeZone }) => {
    let open = [{ start, end }];
    for (const entry of entries) {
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
      .map((part) => ({ id: `${id}@${part.start}`, actor, context, timeZone, ...part }));
  });
}

export function sameActor(a: Actor, b: Actor): boolean {
  return a.type === "agent" ? b.type === "agent" && a.id === b.id : b.type === "person";
}
