import type { Range } from "./review.js";
import type { Timestamp } from "./types.js";

const MINUTE = 60_000;
/** People pause this long all the time, and it is as exact as looking once a minute can be. Never a break. */
export const SHORT_SILENCE_MS = 2 * MINUTE;
/** After this long without activity, a device stops saying when its person comes and goes. */
export const WATCH_MS = 120 * MINUTE;

/** Clocks of two devices differ a little, so activity this soon after one says away can be from just before. */
const OTHER_DEVICE_MS = 10_000;

/** A device noticed its last input was at this time, or that input came back. */
export interface PresenceMark {
  kind: "away" | "back";
  at: Timestamp;
  deviceId?: string;
}

/** Why a device stopped recording: paused, switched to timers only, in a repo that is skipped, VS Code closed, or an extension that does not say. */
export type StopReason = "paused" | "manual" | "skipped" | "closed" | "off";
export interface Stop {
  at: Timestamp;
  why: StopReason;
}

/**
 * When the person was away from their computers. A device left alone says away too while they work at another one,
 * so any sign of them ends it: input on any device, or activity.
 * A device can still record for a moment after its own last input, and only what comes from that one is let through.
 * @param activity the person's own activity, in order
 */
export function awayPeriods(marks: readonly PresenceMark[], activity: readonly { at: Timestamp; deviceId?: string }[]): Range[] {
  const sorted = [...marks].sort((a, b) => a.at - b.at);
  let next = 0;
  return sorted.flatMap(({ kind, at: start, deviceId }, index) => {
    if (kind !== "away") return [];
    while (next < activity.length && activity[next]!.at <= start + OTHER_DEVICE_MS) next++;
    let seen = next;
    while (seen < activity.length && activity[seen]!.deviceId === deviceId && activity[seen]!.at <= start + SHORT_SILENCE_MS) seen++;
    const back = sorted.find((mark, i) => i > index && mark.kind === "back" && mark.at > start)?.at ?? Infinity;
    const end = Math.min(back, activity[seen]?.at ?? Infinity);
    return end > start ? [{ start, end }] : [];
  });
}

/** What a gap between two pieces of time was, as far as the devices could tell. It only explains, and never decides what counts. */
export function gapKind(
  gap: Range,
  away: readonly Range[],
  returns: readonly Timestamp[],
  stops: readonly Stop[] = [],
): { away: number } | "present" | StopReason | undefined {
  // Turning it off ends a session whatever else happened, so that comes first.
  const off = stops.find(({ at, why }) => why !== "closed" && at >= gap.start && at < Math.max(gap.end, gap.start + 1));
  if (off) return off.why;
  const covered = [...away].sort((a, b) => a.start - b.start).reduce(
    (sum, period) => {
      const start = Math.max(period.start, gap.start, sum.until);
      const end = Math.min(period.end, gap.end);
      return end > start ? { time: sum.time + end - start, until: end } : sum;
    },
    { time: 0, until: 0 },
  );
  if (covered.time >= MINUTE) return { away: covered.time };
  // VS Code was last seen open up to a minute before the last activity, or after it.
  if (stops.some(({ at, why }) => why === "closed" && at >= gap.start - SHORT_SILENCE_MS && at < gap.end)) return "closed";
  // Coming back is only reported by a device that watched the whole time.
  const watched = gap.end - gap.start <= WATCH_MS && returns.some((at) => at > gap.start && at <= gap.end + SHORT_SILENCE_MS);
  return watched ? "present" : undefined;
}
