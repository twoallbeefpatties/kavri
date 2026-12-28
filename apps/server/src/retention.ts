import { randomUUID } from "node:crypto";
import { draftsFrom, sameActor, type Actor, type TimeEntry } from "@kavri/core";
import { draftsBetween, sessionsBetween, timersOf } from "./drafts.js";
import { ApiError } from "./http.js";
import { MAX_IDLE_MINUTES, type Person, type Store } from "./store.js";

const DAY = 86_400_000;
const MAX_IDLE = MAX_IDLE_MINUTES * 60_000;

/**
 * Deletes recorded activity older than each person chose to keep. Accepted time stands alone, so it stays.
 * Work happens in stretches with a long silence between them, and only a whole stretch with nothing left to accept
 * goes. So nothing recorded is lost before the person has seen it, and what is left still adds up the same.
 */
export function deleteOldActivity(store: Store, now: number): number {
  let removed = 0;
  for (const { id } of store.users()) {
    const days = store.keepActivityDays(id);
    if (days !== null) removed += deleteOldActivityOf(store, id, now - days * DAY);
  }
  return removed;
}

function deleteOldActivityOf(store: Store, person: string, before: number): number {
  return store.together(() => {
    const stretches: { start: number; end: number }[] = [];
    // Reads a little further, to see whether the last stretch goes on.
    for (const { at } of store.eventsBetween(person, 0, before + MAX_IDLE)) {
      const last = stretches.at(-1);
      if (last && at - last.end <= MAX_IDLE) last.end = at;
      else stretches.push({ start: at, end: at });
    }
    const old = stretches.filter(({ end }) => end + MAX_IDLE < before);
    if (old.length === 0) return 0;
    const { sessions } = sessionsBetween(store, person, 0, before);
    const timers = timersOf(store, person);
    const open = draftsFrom(sessions, store.entriesBetween(person, 0, before + 2 * DAY), timers);
    // A timer hides what was recorded since it started, and a stop can still arrive that shows it again.
    const hidden = Math.min(Infinity, ...timers.filter((timer) => timer.end === undefined).map((timer) => timer.start));
    let removed = 0;
    for (const { start, end } of old) {
      if (end >= hidden || open.some((draft) => draft.start <= end && draft.end >= start)) continue;
      removed += store.deleteActivity(person, start, end);
      store.deletePauses(person, start, end + MAX_IDLE);
    }
    store.repos.forgetUnused(person);
    return removed;
  });
}

export interface Erased {
  /** Accepted and deleted entries. */
  entries: number;
  /** Stretches that were still to accept. */
  drafts: number;
  activity: number;
  timers: number;
  notes: number;
  commits: number;
}

interface Range {
  from: number;
  to: number;
  /** Left out, everyone's time in this person's account: their own and their agents'. */
  actor?: Actor;
}

/**
 * Deletes everything about a range of time for good. Nothing outside the range changes: it refuses if something
 * reaches across an edge, and repairs what is left so that timers end where they did and no session
 * carries on across the hole.
 */
export function erase(store: Store, person: Person, webDevice: string, range: Range, now: number, preview = false): Erased {
  return store.together(() => {
    const { from, to, actor } = range;
    const about = (item: { actor: Actor }) => !actor || sameActor(item.actor, actor);
    const found = draftsBetween(store, person, from - 1, to + 1);
    const inside = ({ start, end }: { start: number; end: number }) => start < to && end > from;
    const entries = found.entries.filter(about).filter(inside);
    // Activity that only touches an edge matters too, since its first or last signal can be inside the range.
    const drafts = found.drafts.filter(about).filter((draft) => draft.source === "activity" || inside(draft));
    const before = found.timers.filter(about);
    const timers = before.filter(({ start, end = Infinity }) => start < to && end > from);

    if (store.work.isLocked(person, undefined, entries.map(({ id }) => id))) {
      throw new ApiError(409, "time_locked", "Some of this time was submitted for review, so it cannot be deleted. Take it back first, or ask for it to be sent back.");
    }
    if (timers.some(({ end }) => end === undefined)) {
      throw new ApiError(409, "timer_running", "A timer is running in this time. Stop it first.");
    }
    const crosses = ({ start, end = Infinity }: { start: number; end?: number }) => start < from || end > to;
    if ([...entries, ...drafts, ...timers].some(crosses)) {
      throw new ApiError(409, "reaches_outside", "Something here starts earlier or ends later. Choose more days, or split it first, then try again.");
    }

    const erased: Erased = {
      entries: entries.length,
      drafts: drafts.length,
      timers: timers.length,
      ...store.countRecorded(person, from, to, actor),
    };
    if (preview) return erased;

    const beside = (part: { from: number; to: number }) => store.eventsBetween(person, part.from, part.to);
    const earlier = beside({ from: from - MAX_IDLE, to: from - 1 });
    // The end belongs to what comes next, if that starts right there. Otherwise it would stay behind, and could count again.
    const goesOn = [...found.entries, ...found.drafts].filter(about).some(({ start }) => start === to);
    const later = beside({ from: to + 1, to: to + MAX_IDLE }).filter(about);
    const actors = [...new Map(earlier.filter(about).map((event) => [JSON.stringify(event.actor), event])).values()]
      .filter((event) => later.some((next) => sameActor(next.actor, event.actor)));

    for (const { id } of entries) store.eraseEntry(person, id);
    store.eraseRecorded(person, from, to, actor, actor !== undefined && !goesOn);

    // Without this, a session would carry on across the hole and the time would come back.
    const { timeZone = "UTC" } = [...entries, ...drafts, ...earlier][0] ?? {};
    const add = (kind: "pause" | "stop", at: number, who: Actor) =>
      store.addMarks(webDevice, [{ id: randomUUID(), kind, at, timeZone, actor: who }], now, false);
    for (const event of actors) add("pause", from, event.actor);
    // A timer before this may have been stopped by the start of one that is gone.
    const left = new Map(timersOf(store, person).map((timer) => [timer.id, timer.end]));
    for (const timer of before) {
      if (left.has(timer.id) && timer.end !== undefined && left.get(timer.id) !== timer.end) add("stop", timer.end, timer.actor);
    }
    if (person !== null) store.repos.forgetUnused(person);
    return erased;
  });
}

/** Deletes one entry for good, with whatever was recorded in it. */
export function eraseEntry(store: Store, person: Person, webDevice: string, entry: TimeEntry, now: number): Erased {
  return erase(store, person, webDevice, { from: entry.start, to: entry.end, actor: entry.actor }, now);
}
