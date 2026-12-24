import { sameActor, type Draft, type TimeEntry, type WorkContext } from "@tymora/core";
import type { Note, Review } from "./api.js";

/** One line on the page: time still to review, or a decision already made. */
export type Item = ({ status: "draft" } & Draft) | TimeEntry;

export interface Range {
  start: number;
  end: number;
}

/** Local midnight to local midnight, so days with a clock change are 23 or 25 hours. */
export function dayRange(date: Date): Range {
  const at = (days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
  return { start: at(0), end: at(1) };
}

export function shiftDay(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function itemsOf(review: Review): Item[] {
  const drafts = review.drafts.map((draft) => ({ ...draft, status: "draft" as const }));
  return [...drafts, ...review.entries].sort((a, b) => a.start - b.start || a.end - b.end);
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

/** Counts only the part inside the day. Deleted time never counts. */
export function total(items: readonly Item[], day: Range): number {
  return items
    .filter((item) => item.status !== "deleted")
    .reduce((sum, item) => sum + Math.max(0, Math.min(item.end, day.end) - Math.max(item.start, day.start)), 0);
}

/** Accepts, relabels, or deletes one item. */
export function decide(
  item: Item,
  change: { status: TimeEntry["status"]; context?: WorkContext },
  newId: () => string,
): TimeEntry {
  const context = change.context ?? item.context;
  const relabeled = !sameContext(context, item.context);
  return {
    // A decision on an entry changes that entry. A draft becomes a new one.
    id: item.status === "draft" ? newId() : item.id,
    status: change.status,
    actor: item.actor,
    context,
    start: item.start,
    end: item.end,
    timeZone: item.timeZone,
    corrected: change.status === "deleted" || relabeled || (item.status !== "draft" && item.corrected),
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

export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return ms > 0 ? "<1m" : "0m";
  const hours = Math.floor(minutes / 60);
  return hours === 0 ? `${minutes}m` : `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}
