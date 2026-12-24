import { randomUUID } from "node:crypto";
import { awayPeriods, buildSessions, buildTimers, draftsFrom, isClockAhead, type Links, type NewEvent, type NewMark, type SetAside, type Timer } from "@kavri/core";
import type { Person, Store } from "./store.js";

const DAY = 86_400_000;
/** One entry can cover this many days. */
export const MAX_ENTRY_DAYS = 31;
/** A device that was offline sends its time in parts, so wait until nothing more has come for this long. */
const QUIET_MS = 5 * 60_000;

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

/** Fills in what drafts are probably for, and whether a person has to accept them. */
function described<T extends Omit<Timer, "timeZone">>(store: Store, person: Person, drafts: readonly T[]): (T & Links & { toAccept: boolean })[] {
  const suggest = store.work.suggester(person);
  const reviewed = new Set(store.work.projects().filter(({ needsReview }) => needsReview).map(({ id }) => id));
  return drafts.map((draft) => {
    const links = suggest(draft.context, draft.taskId);
    // Nobody meant to record a month without a break, so a person has to look at that too.
    const toAccept = (links.projectId !== undefined && reviewed.has(links.projectId)) || (draft.end ?? draft.start) - draft.start > MAX_ENTRY_DAYS * DAY;
    return { ...draft, ...links, toAccept };
  });
}

/**
 * Accepts recorded time that is over, unless its project needs review. Safe to repeat.
 * Time from before the first account waits for it, since only an account has projects.
 */
export function acceptRecorded(store: Store, person: Person, from: number, to: number, now: number): number {
  if (person === null) return 0;
  const idleAt = store.limitAt("idle_times", person);
  let accepted = 0;
  for (const { id: _, source: __, toAccept, ...recorded } of described(store, person, draftsBetween(store, person, from, to).drafts)) {
    const { start, end } = recorded;
    // Work can still go on from here, or a break in it can still arrive.
    if (toAccept || end + idleAt(end) >= now || store.lastReceived(person, start, end + idleAt(end)) + QUIET_MS > now) continue;
    const entry = { ...recorded, id: randomUUID(), status: "accepted" as const, corrected: false, automatic: true };
    if (store.putEntry(person, entry, [], now) === "saved") accepted++;
  }
  return accepted;
}

/** Lets something that arrived late correct time that was already accepted by itself, such as a timer from an offline device. */
export function reopenAround(store: Store, person: Person, added: readonly (NewEvent | NewMark)[]) {
  if (person === null) return;
  const idleAt = store.limitAt("idle_times", person);
  const noted = added.filter((item) => !("kind" in item) || !["note", "commit", "edit", "remove", "restore", "closed"].includes(item.kind));
  // A silence of exactly the idle time still joins, so this reaches a little further.
  const ranges = noted.map(({ actor, at }) => ({ actor, start: at - idleAt(at) - 1, end: at + idleAt(at) + 1 }));
  // A timer replaces everything recorded while it ran, not only around its start and stop.
  const moments = new Set(noted.flatMap((item) => ("kind" in item && (item.kind === "start" || item.kind === "stop") ? [item.at] : [])));
  if (moments.size > 0) {
    for (const { actor, start, end = Infinity } of timersOf(store, person)) {
      if (moments.has(start) || moments.has(end)) ranges.push({ actor, start, end: Math.min(end, Number.MAX_SAFE_INTEGER) });
    }
  }
  store.reopen(person, ranges);
}

/** What a range holds, once everything that needs no one's OK is accepted. */
export function reviewBetween(store: Store, person: Person, from: number, to: number, now: number) {
  acceptRecorded(store, person, from, to, now);
  const found = draftsBetween(store, person, from, to);
  const running = found.timers.filter((timer) => timer.end === undefined && timer.start < to && now > from);
  return { ...found, drafts: described(store, person, found.drafts), running: described(store, person, running) };
}
