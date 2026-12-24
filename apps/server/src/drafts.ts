import { awayPeriods, buildSessions, buildTimers, draftsFrom, isClockAhead, type SetAside } from "@kavri/core";
import type { Person, Store } from "./store.js";

const DAY = 86_400_000;

export const timersOf = (store: Store, person: Person) => buildTimers(store.timerMarks(person).filter((mark) => !isClockAhead(mark)));

/** Reads a day either side, so sessions that cross the edges come back whole. */
export function sessionsBetween(store: Store, person: Person, from: number, to: number) {
  const pauses = store.pausesBetween(person, from - DAY, to + DAY).filter((pause) => !isClockAhead(pause));
  const events = store.eventsBetween(person, from - DAY, to + DAY);
  const presence = store.presenceBetween(person, from - DAY, to + DAY).filter((mark) => !isClockAhead(mark));
  const activity = events.filter((event) => event.actor.type === "person" && !isClockAhead(event)).map(({ at }) => at);
  const away = awayPeriods(presence, activity);
  const limits = { idleTimeoutMs: store.limitAt("idle_times", person), awayTimeoutMs: store.limitAt("away_limits", person) };
  const returns = presence.filter(({ kind }) => kind === "back").map(({ at }) => at);
  return { ...buildSessions(events, limits, pauses, away), away, returns };
}

/** Records whose clock ran ahead, by device, so the person can see which one to fix. */
export function setAside(records: readonly { deviceId: string; at: number; receivedAt?: number }[], names: ReadonlyMap<string, string>): SetAside[] {
  const devices = new Map<string, SetAside>();
  for (const { deviceId, at, receivedAt = at } of records) {
    const found = devices.get(deviceId) ?? { device: names.get(deviceId) ?? "", count: 0, start: at, end: at, aheadMs: 0 };
    found.count++;
    found.start = Math.min(found.start, at);
    found.end = Math.max(found.end, at);
    found.aheadMs = Math.max(found.aheadMs, at - receivedAt);
    devices.set(deviceId, found);
  }
  return [...devices.values()];
}

/** What is still to accept in a range, and what it was worked out from. */
export function draftsBetween(store: Store, person: Person, from: number, to: number) {
  const { sessions, rejected, away, returns } = sessionsBetween(store, person, from, to);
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
  return { drafts: draftsFrom(sessions, entries, timers).filter(overlaps), entries: entries.filter(overlaps), timers, rejected, away, returns };
}
