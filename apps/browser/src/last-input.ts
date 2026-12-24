/** Chrome's own check: has anyone touched the computer within this many seconds? 15 is the least it takes. */
export type AskIdle = (seconds: number) => Promise<"active" | "idle" | "locked">;

const SHORTEST = 15;
/** Nobody asks about longer than this. */
const LONGEST = 4 * 60 * 60;

/**
 * When the computer last had input, in any app. Chrome only answers yes or no, so this narrows it down to a second.
 * It is one number, like the one VS Code's extension uses: never which key, app, or window.
 * @param known the last input found before, which this one cannot be earlier than
 */
export async function lastInput(ask: AskIdle, now: number, known = 0): Promise<number | undefined> {
  const seen = known > 0 && known <= now ? known : undefined;
  const nearest = await ask(SHORTEST);
  if (nearest === "active") return now;
  // A locked screen has nobody at it, and hides when that began.
  if (nearest === "locked") return seen;
  let idle = SHORTEST;
  let active = Math.max(SHORTEST + 1, Math.min(LONGEST, seen === undefined ? LONGEST : Math.ceil((now - seen) / 1000)));
  if ((await ask(active)) !== "active") return seen;
  while (active - idle > 1) {
    const middle = Math.floor((idle + active) / 2);
    if ((await ask(middle)) === "active") active = middle;
    else idle = middle;
  }
  const at = now - active * 1000;
  // Two looks at the same input can differ by a second or two.
  return seen !== undefined && at <= seen + 2000 ? seen : at;
}
