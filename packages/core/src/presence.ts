import type { Range } from "./review.js";
import type { Timestamp } from "./types.js";

const MINUTE = 60_000;
/** People pause this long all the time, and it is as exact as looking once a minute can be. Never a break. */
export const SHORT_SILENCE_MS = 2 * MINUTE;
/** After this long without activity, a device stops saying when its person comes and goes. */
export const WATCH_MS = 120 * MINUTE;

/** A device noticed its last input was at this time, or that input came back. */
export interface PresenceMark {
  kind: "away" | "back";
  at: Timestamp;
}

/**
 * When the person was away from their computers. A device left alone says away too while they work at another one,
 * so any sign of them ends it: input on any device, or activity.
 * @param activity times of the person's own activity, in order
 */
export function awayPeriods(marks: readonly PresenceMark[], activity: readonly Timestamp[]): Range[] {
  const sorted = [...marks].sort((a, b) => a.at - b.at);
  let next = 0;
  return sorted.flatMap(({ kind, at: start }, index) => {
    if (kind !== "away") return [];
    while (next < activity.length && activity[next]! <= start + SHORT_SILENCE_MS) next++;
    const back = sorted.find((mark, i) => i > index && mark.kind === "back" && mark.at > start)?.at ?? Infinity;
    const end = Math.min(back, activity[next] ?? Infinity);
    return end > start ? [{ start, end }] : [];
  });
}

/** What a gap between two pieces of time was, as far as the devices could tell. */
export function gapKind(gap: Range, away: readonly Range[], returns: readonly Timestamp[]): { away: number } | "present" | undefined {
  const covered = [...away].sort((a, b) => a.start - b.start).reduce(
    (sum, period) => {
      const start = Math.max(period.start, gap.start, sum.until);
      const end = Math.min(period.end, gap.end);
      return end > start ? { time: sum.time + end - start, until: end } : sum;
    },
    { time: 0, until: 0 },
  );
  if (covered.time >= MINUTE) return { away: covered.time };
  // Coming back is only reported by a device that watched the whole time.
  const watched = gap.end - gap.start <= WATCH_MS && returns.some((at) => at > gap.start && at <= gap.end + SHORT_SILENCE_MS);
  return watched ? "present" : undefined;
}
