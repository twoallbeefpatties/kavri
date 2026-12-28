import type { NewMark, Range } from "@kavri/core";
import type { Saved } from "./storage.js";
import type { Watching } from "./watch.js";

/** How long an answer about a gap can be taken back. A device can only add, so it is not sent before that. */
export const UNDO_MS = 10_000;

export interface Held {
  gap: Range;
  /** What the gap counts as. Missing if it was not work. */
  label?: string | undefined;
  marks: NewMark[];
  until: number;
}

/** Keeps an answer here for a moment. The one before it can no longer be taken back. */
export function hold({ marks, held }: Saved, { watched, marks: added }: Watching, gap: Range, label: string | undefined, now: number): Partial<Saved> {
  return { watched, ...(held && { marks: [...marks, ...held.marks] }), held: { gap, label, marks: added, until: now + UNDO_MS } };
}

/** Lets an answer be sent once its moment has passed. */
export function release({ marks, held }: Saved, now: number): Partial<Saved> | undefined {
  return held && now >= held.until ? { marks: [...marks, ...held.marks], held: undefined } : undefined;
}

/** Nothing was sent yet, so the gap is simply open again. Undefined if it is too late. */
export function takeBack({ watched, held }: Saved, start: number): Partial<Saved> | undefined {
  if (held?.gap.start !== start) return undefined;
  const { tracker } = watched;
  const settled = (tracker.settled ?? []).filter((gap) => gap.start !== held.gap.start || gap.end !== held.gap.end);
  return { watched: { ...watched, tracker: { ...tracker, settled } }, held: undefined };
}
