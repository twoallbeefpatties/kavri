import { buildSessions, buildTimers, draftsFrom, isClockAhead } from "@tymora/core";
import type { Person, Store } from "./store.js";

const DAY = 86_400_000;

export const timersOf = (store: Store, person: Person) => buildTimers(store.timerMarks(person).filter((mark) => !isClockAhead(mark)));

/** Reads a day either side, so sessions that cross the edges come back whole. */
export function sessionsBetween(store: Store, person: Person, from: number, to: number) {
  const pauses = store.pausesBetween(person, from - DAY, to + DAY).filter((pause) => !isClockAhead(pause));
  return buildSessions(store.eventsBetween(person, from - DAY, to + DAY), { idleTimeoutMs: store.idleAt(person) }, pauses);
}

/** What is still to accept in a range, and what it was worked out from. */
export function draftsBetween(store: Store, person: Person, from: number, to: number) {
  const { sessions, rejected } = sessionsBetween(store, person, from, to);
  const timers = timersOf(store, person);
  // Sessions and timers can reach past the range, so entries out there matter to them too.
  const reach = { from: from - DAY, to: to + DAY };
  for (const { start, end } of timers) {
    if (end === undefined || start >= to || end <= from) continue;
    reach.from = Math.min(reach.from, start);
    reach.to = Math.max(reach.to, end);
  }
  const entries = store.entriesBetween(person, reach.from, reach.to);
  const overlaps = (range: { start: number; end: number }) => range.start < to && range.end > from;
  return { drafts: draftsFrom(sessions, entries, timers).filter(overlaps), entries: entries.filter(overlaps), timers, rejected };
}
