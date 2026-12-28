import {
  GAP_UP_TO_MS,
  isRecorded,
  sameActor,
  total,
  type Actor,
  type Commit,
  type Item,
  type Links,
  type Note,
  type Range,
  type TimeEntry,
  type WorkContext,
} from "@kavri/core";
import type { MergedPull } from "./api.js";
import { linksOf, relink, type LinkChange, type Task } from "./work.js";

export function shiftDay(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Local midnight at the start of a day written as 2026-12-21. */
export function dayOf(text: string): Date {
  const [year, month, date] = text.split("-").map(Number);
  return new Date(year!, month! - 1, date!);
}

/** One line of a day's list. */
export type Line =
  | { type: "item"; item: Item }
  | { type: "gap"; id: string; length: number; before: Item; after: Item; meetings: OpenMeeting[] }
  | { type: "meeting"; meeting: OpenMeeting }
  | { type: "note"; note: Note }
  | { type: "commit"; commit: Commit }
  | { type: "pull"; pull: MergedPull };

/** Idle time shorter than this is not worth a line of its own. */
export const SHOW_IDLE_MS = 60_000;

/** Time in a meeting that nothing covers yet. */
export interface OpenMeeting extends Range {
  title?: string;
}
/** Less than this of a meeting is not worth offering. */
const MIN_MEETING_MS = 2 * 60_000;

/** The parts of meetings that are over and have no time yet. Deleted time counts as time, since the person decided on it. */
export function openMeetings(meetings: readonly OpenMeeting[], covered: readonly Range[], now: number): OpenMeeting[] {
  const open: OpenMeeting[] = [];
  const taken = [...covered];
  for (const meeting of [...meetings].sort((a, b) => a.start - b.start)) {
    if (meeting.end > now) continue;
    let from = meeting.start;
    for (const { start, end } of [...taken, { start: meeting.end, end: meeting.end }].sort((a, b) => a.start - b.start)) {
      const until = Math.min(start, meeting.end);
      if (until - from >= MIN_MEETING_MS) {
        open.push({ ...meeting, start: from, end: until });
        // Two meetings at once are offered as one.
        taken.push({ start: from, end: until });
      }
      from = Math.max(from, end);
    }
  }
  return open;
}

/** Items with the gaps between them, and each note, commit, and merged pull request after the work it was made in. */
export function linesOf(
  items: readonly Item[],
  noted: readonly Note[],
  commits: readonly Commit[] = [],
  meetings: readonly OpenMeeting[] = [],
  pulls: readonly MergedPull[] = [],
): Line[] {
  const lines: Line[] = [];
  const inGap = (meeting: OpenMeeting) => items.length > 0 && meeting.start >= items[0]!.end && meeting.end <= items.at(-1)!.start;
  const notes = [
    ...meetings.filter((meeting) => !inGap(meeting)).map((meeting) => ({ at: meeting.start, line: { type: "meeting" as const, meeting } })),
    ...noted.map((note) => ({ at: note.at, line: { type: "note" as const, note } })),
    ...commits.map((commit) => ({ at: commit.at, line: { type: "commit" as const, commit } })),
    ...pulls.map((pull) => ({ at: pull.at, line: { type: "pull" as const, pull } })),
  ].sort((a, b) => a.at - b.at);
  let next = 0;
  const addNotes = (until: number) => {
    for (; next < notes.length && notes[next]!.at < until; next++) lines.push(notes[next]!.line);
  };
  let before: Item | undefined;
  for (const item of items) {
    if (before) addNotes(before.end);
    if (before && item.start - before.end >= SHOW_IDLE_MS) {
      lines.push({ type: "gap", id: item.id, length: item.start - before.end, before, after: item, meetings: meetings.filter(({ start, end }) => start >= before!.end && end <= item.start) });
    }
    addNotes(item.start);
    lines.push({ type: "item", item });
    before = item;
  }
  addNotes(Infinity);
  return lines;
}

export type CommitLine = Extract<Line, { type: "commit" }>;

/** A busy hour can hold a dozen commits, which would push the time itself off the screen. */
const FOLD_FROM = 3;

/** Puts commits that follow each other behind one line, unless there are only a few. */
export function foldCommits(lines: readonly Line[]): (Line | { type: "commits"; lines: CommitLine[] })[] {
  const folded: (Line | { type: "commits"; lines: CommitLine[] })[] = [];
  for (let at = 0; at < lines.length; ) {
    const run: CommitLine[] = [];
    for (let line = lines[at + run.length]; line?.type === "commit"; line = lines[at + run.length]) run.push(line);
    if (run.length >= FOLD_FROM) folded.push({ type: "commits", lines: run });
    else folded.push(...(run.length > 0 ? run : [lines[at]!]));
    at += run.length || 1;
  }
  return folded;
}

/** Accepts, relabels, links, moves, or deletes one item. Accepting a draft keeps the task and project suggested for it. */
export function decide(
  item: Item,
  change: { status: TimeEntry["status"]; context?: WorkContext; links?: Links; range?: Range },
  newId: () => string,
): TimeEntry {
  const context = change.context ?? item.context;
  const { start, end } = change.range ?? item;
  const changed = !sameContext(context, item.context) || start !== item.start || end !== item.end;
  return {
    // A decision on an entry changes that entry. A draft becomes a new one.
    id: item.status === "draft" ? newId() : item.id,
    status: change.status,
    actor: item.actor,
    context,
    start,
    end,
    timeZone: item.timeZone,
    // Choosing a task is not a fix: the time itself was right.
    ...(change.status !== "deleted" && linksOf(change.links ?? item)),
    corrected: change.status === "deleted" || changed || (item.status !== "draft" && item.corrected),
  };
}

/** What to change on many items at once. Whatever is missing stays as it is. */
export interface BulkChange {
  links: LinkChange;
  key?: string;
  branch?: string;
}

/** One of many items after the same change. Its times never change. */
export function bulkEdited(item: Item, { links, key, branch }: BulkChange, tasks: readonly Task[], newId: () => string): TimeEntry {
  const label = branch ?? item.context.branch;
  const context = { ...item.context, key: key ?? item.context.key, ...(label && { branch: label }) };
  return decide(item, { status: "accepted", context, links: relink(item, links, tasks) }, newId);
}

/** What a gap can count as with one click: the work before it, or after it if that was something else. */
export function gapChoices(before: Item, after: Item): Item[] {
  const what = ({ context, projectId, taskId, workTypeId }: Item) => JSON.stringify([context.key, context.branch, projectId, taskId, workTypeId]);
  return what(before) === what(after) ? [before] : [before, after];
}

/** Time between two of a person's items that they have not decided on. */
export interface OpenGap extends Range {
  /** What it could be more of. */
  choices: Item[];
}
/** Changes when the time beside a gap does, so a gap that was put aside is asked about again. */
export const gapKey = ({ start, end }: Range) => `${start}-${end}`;

/**
 * The gaps in a day, as the Day view shows them, less time that the person deleted, since they decided on that. Long
 * ones, such as a night after working past midnight, are only in Day.
 */
export function gapsOf(items: readonly Item[], day: Range): OpenGap[] {
  const own = items.filter((item) => item.actor.type === "person" && item.start < day.end && item.end > day.start);
  const deleted = own.filter((item) => item.status === "deleted").sort((a, b) => a.start - b.start);
  return linesOf(own.filter((item) => item.status !== "deleted"), []).flatMap((line) => {
    if (line.type !== "gap") return [];
    const choices = gapChoices(line.before, line.after);
    const until = line.after.start;
    const open: OpenGap[] = [];
    let start = line.before.end;
    for (const cut of [...deleted, { start: until, end: until }]) {
      const end = Math.min(cut.start, until);
      if (end - start >= SHOW_IDLE_MS && end - start <= GAP_UP_TO_MS) open.push({ start, end, choices });
      start = Math.max(start, cut.end);
    }
    return open;
  });
}

/** Whether two stretches are one piece of work that only a pause or a restart cut in two. */
export function joins(before: Item, after: Item): boolean {
  return (
    before.status !== "deleted" &&
    after.status !== "deleted" &&
    sameActor(before.actor, after.actor) &&
    after.start >= before.end &&
    after.start - before.end < SHOW_IDLE_MS &&
    gapChoices(before, after).length === 1
  );
}

/** Cuts an item in two. The first part keeps what it was for, and the second gets its own. Both are accepted. */
export function splitItem(
  item: Item,
  at: number,
  second: { context: WorkContext; links: Links },
  newId: () => string,
): [TimeEntry, TimeEntry] {
  const first = decide(item, { status: "accepted", range: { start: item.start, end: at } }, newId);
  return [
    first,
    {
      id: newId(),
      status: "accepted",
      actor: item.actor,
      context: second.context,
      start: at,
      end: item.end,
      timeZone: item.timeZone,
      ...linksOf(second.links),
      corrected: true,
    },
  ];
}

/** The first moment after the start that a clock shows this time, such as 14:30. */
export function nextClock(start: number, time: string): number {
  const [hour, minute] = time.split(":").map(Number);
  const date = new Date(start);
  date.setHours(hour!, minute!, 0, 0);
  if (date.getTime() <= start) date.setDate(date.getDate() + 1);
  return date.getTime();
}

export interface MergePlan {
  range: Range;
  /** Everything the merge covers, which can be more than was selected. */
  covered: Item[];
  /** Time in the merge that no activity covers now. */
  idle: number;
  /** Labels to choose from, the one with the most time first. */
  contexts: WorkContext[];
}

/** Undefined when the selection cannot be merged: fewer than two items, or a person with an agent. */
export function planMerge(selected: readonly Item[], all: readonly Item[]): MergePlan | undefined {
  const first = selected[0];
  if (!first || selected.length < 2 || !selected.every((item) => sameActor(item.actor, first.actor))) return undefined;

  const range = {
    start: Math.min(...selected.map((item) => item.start)),
    end: Math.max(...selected.map((item) => item.end)),
  };
  const covered = all.filter(
    (item) => sameActor(item.actor, first.actor) && item.start < range.end && item.end > range.start,
  );

  const byLabel = new Map<string, { context: WorkContext; time: number }>();
  for (const item of covered) {
    if (item.status === "deleted") continue;
    const label = JSON.stringify([item.context.key, item.context.branch]);
    const known = byLabel.get(label) ?? { context: item.context, time: 0 };
    known.time += item.end - item.start;
    byLabel.set(label, known);
  }
  return {
    range,
    covered,
    idle: range.end - range.start - total(covered, range),
    contexts: [...byLabel.values()].sort((a, b) => b.time - a.time).map(({ context }) => context),
  };
}

export function mergedEntry(plan: MergePlan, context: WorkContext, newId: () => string) {
  const first = plan.covered[0]!;
  // The label says what the time was for, so its longest part decides the links too.
  const main = plan.covered
    .filter((item) => item.status !== "deleted" && sameContext(item.context, context))
    .reduce<Item | undefined>((most, item) => (most && most.end - most.start >= item.end - item.start ? most : item), undefined);
  const entry: TimeEntry = {
    id: newId(),
    status: "accepted",
    actor: first.actor,
    context,
    ...plan.range,
    timeZone: first.timeZone,
    ...linksOf(main ?? {}),
    corrected: true,
  };
  return { entry, replaces: plan.covered.filter((item) => item.status !== "draft").map((item) => item.id) };
}

export function sameContext(a: WorkContext, b: WorkContext) {
  return a.key === b.key && a.branch === b.branch;
}

/** What a change did, so it can be taken back. */
export interface Change {
  /** The entry it saved. Left out when it only removed one. */
  saved?: TimeEntry;
  /** Entries it changed or removed, as they were. */
  before: TimeEntry[];
}

export interface Undo {
  remove: string[];
  restore: TimeEntry[];
}

/** Steps that take back one change. Each step is safe to repeat. */
export function undoOf({ saved, before }: Change): Undo {
  const same = before.filter((entry) => entry.id === saved?.id);
  return {
    remove: saved && same.length === 0 ? [saved.id] : [],
    // The changed entry goes first, to make room for others it took the place of.
    restore: [...same, ...before.filter((entry) => entry.id !== saved?.id)],
  };
}

export interface TimeFields extends Range {
  context: WorkContext;
  links?: Links;
}

export type SavePlan =
  | { problem: "order" | "future" }
  | { problem: "overlap"; with: TimeEntry }
  | { change: Change & { saved: TimeEntry }; replaces: string[]; /** Recorded time from elsewhere it now covers. */ covered: number; /** What was cut off, saved as deleted. */ cut: TimeEntry[] };

/**
 * Checks new or edited time against everything around it.
 * Recorded time gives way to what a person enters, even once accepted by itself, but another decision never does.
 */
export function planSave(
  target: Item | undefined,
  { context, links = {}, start, end }: TimeFields,
  around: readonly Item[],
  options: { now: number; timeZone: string; newId: () => string },
): SavePlan {
  if (end <= start) return { problem: "order" };
  if (end > options.now && end !== target?.end) return { problem: "future" };

  const actor: Actor = target?.actor ?? { type: "person" };
  const range = { start, end };
  const others = around.filter(
    (item) => item.id !== target?.id && sameActor(item.actor, actor) && item.start < end && item.end > start,
  );
  const entries = others.filter((item): item is TimeEntry => item.status !== "draft");
  // Deleted time can be used again, but only whole, or the rest of it would come back.
  const blocking = entries.find((entry) => !entry.automatic && (entry.status === "accepted" || entry.start < start || entry.end > end));
  if (blocking) return { problem: "overlap", with: blocking };

  const recorded = around.filter((item) => isRecorded(item) && sameActor(item.actor, actor));
  const already = target ? { start: Math.max(start, target.start), end: Math.min(end, target.end) } : undefined;
  const saved: TimeEntry = target
    ? decide(target, { status: "accepted", context, links, range }, options.newId)
    : // The recording missed it, so it counts as a correction.
      { id: options.newId(), status: "accepted", actor, context, start, end, timeZone: options.timeZone, ...linksOf(links), corrected: true };
  // The recording is still there, so without this the part that was cut off would be accepted again.
  const cut = [
    { start: target?.start ?? start, end: Math.min(target?.end ?? start, start) },
    { start: Math.max(target?.start ?? end, end), end: target?.end ?? end },
  ]
    .filter((part) => target && target.status !== "deleted" && part.end > part.start)
    .map((part): TimeEntry => ({ ...decide(target!, { status: "deleted", range: part }, options.newId), id: options.newId(), corrected: false, automatic: true }));
  return {
    cut,
    change: { saved, before: [...(target && target.status !== "draft" ? [target] : []), ...entries] },
    // Recorded time can reach further, and the server keeps what is left of it.
    replaces: entries.filter((entry) => !entry.automatic).map((entry) => entry.id),
    covered: total(recorded, range) - (already ? total(recorded, already) : 0),
  };
}

/** Where a key takes the timesheet: arrows step by what the view shows, and T comes back to today. */
export function keyStep(key: string, view: "calendar" | "week" | "day", date: Date, now: Date): Date | undefined {
  if (key === "t" || key === "T") return now;
  if (key !== "ArrowLeft" && key !== "ArrowRight") return undefined;
  return shiftDay(date, (key === "ArrowLeft" ? -1 : 1) * (view === "day" ? 1 : 7));
}
