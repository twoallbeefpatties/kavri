import { describe, expect, it } from "vitest";
import { awayPeriods, buildSessions, gapKind, type ActivityEvent } from "../src/index.js";

const MIN = 60_000;
const at = (minute: number) => minute * MIN;
const mark = (kind: "away" | "back", minute: number) => ({ kind, at: at(minute) });
const range = (start: number, end: number) => ({ start: at(start), end: at(end) });

describe("being away", () => {
  it("lasts until input comes back, in whatever order the marks arrive", () => {
    expect(awayPeriods([mark("back", 20), mark("away", 10)], [{ at: at(10) }, { at: at(20) }])).toEqual([range(10, 20)]);
  });
  it("ends with activity on another computer", () => {
    const on = (deviceId: string, minute: number) => ({ at: at(minute), deviceId });
    const marks = [{ ...mark("away", 10), deviceId: "a" }, mark("back", 60)];
    expect(awayPeriods(marks, [on("a", 10), on("a", 11), on("b", 14)])).toEqual([range(10, 14)]);
    // At once, not only after a while: just what the same device still records does not count.
    expect(awayPeriods(marks, [on("a", 10), on("a", 11), on("b", 11.5), on("b", 30)])).toEqual([range(10, 11.5)]);
    expect(awayPeriods(marks, [on("b", 10.1)])).toEqual([range(10, 60)]);
  });
  it("goes on for as long as nobody was seen again", () => {
    expect(awayPeriods([mark("away", 10)], [{ at: at(10) }])).toEqual([{ start: at(10), end: Infinity }]);
  });
});

describe("a session", () => {
  const event = (minute: number, agent?: string): ActivityEvent => ({
    id: `e${minute}${agent}`, deviceId: "d", at: at(minute), timeZone: "UTC", context: { key: "app" },
    actor: agent ? { type: "agent", id: agent } : { type: "person" },
  });
  const shape = (events: ActivityEvent[], ...away: { start: number; end: number }[]) =>
    buildSessions(events, {}, [], away).sessions.map(({ start, end }) => [start / MIN, end / MIN]);

  it("ends at a break as long as the away limit, and not at a shorter one", () => {
    expect(shape([event(0), event(10), event(18)], range(10, 18))).toEqual([[0, 10], [18, 18]]);
    expect(shape([event(0), event(10), event(14)], range(10, 14))).toEqual([[0, 14]]);
  });
  it("goes on if the person was active on another device meanwhile", () => {
    expect(shape([event(0), event(1), event(2), event(3)], range(0, 60))).toEqual([[0, 3]]);
  });
  it("of an agent goes on without its person", () => {
    expect(shape([event(0, "x"), event(10, "x")], range(0, 10))).toEqual([[0, 10]]);
  });
});

describe("a gap", () => {
  it("counts time away once, though two computers saw it", () => {
    expect(gapKind(range(10, 40), [range(10, 30), range(5, 25)], [])).toEqual({ away: 20 * MIN });
  });
  it("is unknown unless a device watched it", () => {
    expect(gapKind(range(10, 40), [], [])).toBeUndefined();
    expect(gapKind(range(10, 40), [], [at(40)])).toBe("present");
    expect(gapKind(range(0, 300), [], [at(300)])).toBeUndefined();
  });
  it("says why recording stopped, before anything else it could have been", () => {
    const paused = { at: at(10), why: "paused" as const };
    const closed = { at: at(9), why: "closed" as const };
    expect(gapKind(range(10, 40), [range(10, 40)], [], [paused])).toBe("paused");
    expect(gapKind(range(10, 10), [], [], [paused])).toBe("paused");
    expect(gapKind(range(11, 40), [], [], [paused])).toBeUndefined();
    expect(gapKind(range(10, 40), [], [at(40)], [closed])).toBe("closed");
    // How long someone was away tells more than that the editor was closed too.
    expect(gapKind(range(10, 40), [range(10, 40)], [], [closed])).toEqual({ away: 30 * MIN });
  });
});
