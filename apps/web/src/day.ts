import {
  sameActor,
  total,
  type Actor,
  type Item,
  type Note,
  type Range,
  type TimeEntry,
  type WorkContext,
} from "@tymora/core";

export function shiftDay(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** One line of a day's list. */
export type Line =
  | { type: "item"; item: Item }
  | { type: "gap"; id: string; length: number }
  | { type: "note"; note: Note };

/** Idle time shorter than this is not worth a line of its own. */
export const SHOW_IDLE_MS = 60_000;

/** Items with the gaps between them, and each note after the work it was written in. */
export function linesOf(items: readonly Item[], notes: readonly Note[]): Line[] {
  const lines: Line[] = [];
  let next = 0;
  const addNotes = (until: number) => {
    for (; next < notes.length && notes[next]!.at < until; next++) lines.push({ type: "note", note: notes[next]! });
  };
  let end: number | undefined;
  for (const item of items) {
    if (end !== undefined) addNotes(end);
    if (end !== undefined && item.start - end >= SHOW_IDLE_MS) {
      lines.push({ type: "gap", id: item.id, length: item.start - end });
    }
    addNotes(item.start);
    lines.push({ type: "item", item });
    end = item.end;
  }
  addNotes(Infinity);
  return lines;
}

/** Accepts, relabels, moves, or deletes one item. */
export function decide(
  item: Item,
  change: { status: TimeEntry["status"]; context?: WorkContext; range?: Range },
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
    corrected: change.status === "deleted" || changed || (item.status !== "draft" && item.corrected),
  };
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
  const entry: TimeEntry = {
    id: newId(),
    status: "accepted",
    actor: first.actor,
    context,
    ...plan.range,
    timeZone: first.timeZone,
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
}

export type SavePlan =
  | { problem: "order" | "future" }
  | { problem: "overlap"; with: TimeEntry }
  | { change: Change & { saved: TimeEntry }; replaces: string[]; /** Recorded time from elsewhere it now covers. */ covered: number };

/**
 * Checks new or edited time against everything around it.
 * Recorded time gives way to what a person enters, but another decision never does.
 */
export function planSave(
  target: Item | undefined,
  { context, start, end }: TimeFields,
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
  const blocking = entries.find((entry) => entry.status === "accepted" || entry.start < start || entry.end > end);
  if (blocking) return { problem: "overlap", with: blocking };

  const drafts = around.filter((item) => item.status === "draft" && sameActor(item.actor, actor));
  const already = target ? { start: Math.max(start, target.start), end: Math.min(end, target.end) } : undefined;
  const saved: TimeEntry = target
    ? decide(target, { status: "accepted", context, range }, options.newId)
    : // The recording missed it, so it counts as a correction.
      { id: options.newId(), status: "accepted", actor, context, start, end, timeZone: options.timeZone, corrected: true };
  return {
    change: { saved, before: [...(target && target.status !== "draft" ? [target] : []), ...entries] },
    replaces: entries.map((entry) => entry.id),
    covered: total(drafts, range) - (already ? total(drafts, already) : 0),
  };
}
