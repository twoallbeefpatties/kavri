import {
  dayRange,
  draftsFrom,
  isWaiting,
  itemsOf,
  normalizeGitRemote,
  shortKey,
  total,
  type Item,
  type Range,
  type Review,
} from "@kavri/core";
import { shiftDay } from "./day.js";
import { linksOf, type SharedEntry } from "./work.js";

/** As `getDay` counts: Sunday is 0. */
export const MONDAY = 1;

/** The seven days of a date's week, from the day it starts on. */
export function weekOf(date: Date, firstDay: number): Range[] {
  const since = (date.getDay() - firstDay + 7) % 7;
  return Array.from({ length: 7 }, (_, index) => dayRange(shiftDay(date, index - since)));
}

export const isWeekend = ({ start }: Range) => [0, 6].includes(new Date(start).getDay());

/**
 * The days of a work week: Monday to Friday, and a weekend day only if it has time or is the open one. Hiding time
 * would leave it out of the totals, and accept it unseen.
 */
export const workDays = (days: readonly Range[], items: readonly Item[], open?: number): Range[] =>
  days.filter((day) => !isWeekend(day) || day.start === open || overlapping(items, day).some(({ status }) => status !== "deleted"));

/** This month, this week, and yesterday, up to the end of today. */
export function recentRange(now: Date, firstDay: number): Range {
  const month = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const yesterday = dayRange(shiftDay(now, -1)).start;
  return { start: Math.min(month, weekOf(now, firstDay)[0]!.start, yesterday), end: dayRange(now).end };
}

export function overlapping(items: readonly Item[], range: Range): Item[] {
  return items.filter((item) => item.start < range.end && item.end > range.start);
}

/** Running timers up to now, less any time already decided on. They count, but cannot be reviewed yet. */
export function liveItems({ running, entries }: Review, now: number): Item[] {
  return running.flatMap(({ projectId, toAccept = false, ...timer }) =>
    draftsFrom([], entries, [{ ...timer, end: Math.max(now, timer.start) }]).map(
      (draft): Item => ({ ...draft, ...(projectId && { projectId }), toAccept, status: "draft" }),
    ),
  );
}

/**
 * A person's own time that counts: accepted, or recorded and not asking for an OK. The server saves the second kind only
 * some minutes after it ends, and until then nothing but a review has it. Agents are left out.
 */
export const ownTime = (review: Review, personId: string, now: number): SharedEntry[] =>
  [...itemsOf(review), ...liveItems(review, now)]
    .filter((item) => item.actor.type === "person" && item.status !== "deleted" && !isWaiting(item))
    .map((item) => ({ id: item.id, personId, key: item.context.key, start: item.start, end: item.end, ...linksOf(item) }));

/** Clock time in hours, so blocks line up with the hour labels even on days with a clock change. */
function hourOf(at: number): number {
  const date = new Date(at);
  return date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
}

export interface Block {
  item: Item;
  /** Hours after midnight. */
  from: number;
  to: number;
}

/** The parts of a day that items take up. */
export function blocksOf(items: readonly Item[], day: Range): Block[] {
  return overlapping(items, day).map((item) => {
    const from = item.start <= day.start ? 0 : hourOf(item.start);
    const to = item.end >= day.end ? 24 : hourOf(item.end);
    return { item, from, to: Math.max(from, to) };
  });
}

/** Hours to draw: working hours, and more when there is time outside them. */
export function hoursShown(blocks: readonly Block[]): { from: number; to: number } {
  return {
    from: Math.floor(Math.min(8, ...blocks.map((block) => block.from))),
    // Room below the last block, for adding time.
    to: Math.min(24, Math.ceil(Math.max(18, ...blocks.map((block) => block.to + 0.5)))),
  };
}

export interface GridRow {
  key: string;
  days: number[];
  total: number;
}

/** Time for each repo or label on each day, the most first. */
export function gridOf(items: readonly Item[], days: readonly Range[]): GridRow[] {
  const keys = [...new Set(items.filter((item) => item.status !== "deleted").map((item) => item.context.key))];
  return keys
    .map((key) => {
      const own = items.filter((item) => item.context.key === key);
      const perDay = days.map((day) => total(own, day));
      return { key, days: perDay, total: perDay.reduce((sum, time) => sum + time, 0) };
    })
    .filter((row) => row.total > 0)
    .sort((a, b) => b.total - a.total);
}

export const TONES = 6;

/** A color for each repo or label. They repeat only once every color is in use. */
export function tonesOf(keys: readonly string[]): Map<string, number> {
  const tones = new Map<string, number>();
  let free = new Set<number>();
  // In a fixed order, starting from a color worked out from the name, so colors rarely change.
  for (const key of [...new Set(keys)].sort()) {
    if (free.size === 0) free = new Set(Array.from({ length: TONES }, (_, tone) => tone));
    let hash = 0;
    for (const letter of key) hash = (hash * 31 + letter.codePointAt(0)!) >>> 0;
    let tone = hash % TONES;
    while (!free.has(tone)) tone = (tone + 1) % TONES;
    free.delete(tone);
    tones.set(key, tone);
  }
  return tones;
}

/**
 * Turns what someone typed into a saved label. The page shows short names, so a short name
 * has to find the full one. Undefined for a web address that could hold a password.
 */
export function keyFrom(typed: string, known: readonly string[]): string | undefined {
  const text = typed.trim();
  if (!text) return undefined;
  if (known.includes(text)) return text;
  const full = known.find((key) => shortKey(key).toLowerCase() === text.toLowerCase());
  if (full) return full;
  if (text.includes("://") || /^\S+@\S+:/.test(text)) return normalizeGitRemote(text);
  return text;
}

/** Like `keyFrom`, for the repos of a project. `owner/repo` is on GitHub, unless that is already a label. */
export function repoFrom(typed: string, known: readonly string[]): string | undefined {
  const key = keyFrom(typed, known);
  if (!key || known.includes(key)) return key;
  const [, name] = /^(?:github\.com\/)?((?!local\/)[a-z\d-]+\/[\w.-]+)$/i.exec(key) ?? [];
  return name ? `github.com/${name.toLowerCase()}` : key;
}
