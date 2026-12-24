import { describe, expect, it } from "vitest";
import { buildSessions, draftsFrom, isLong, LONG_MS, type ActivityEvent, type TimeEntry } from "../src/index.js";

const event = (id: string, at: number, extra: Partial<ActivityEvent> = {}): ActivityEvent => ({
  id,
  deviceId: "laptop",
  at,
  timeZone: "UTC",
  actor: { type: "person" },
  context: { key: "app" },
  ...extra,
});
const entry = (start: number, end: number, extra: Partial<TimeEntry> = {}): TimeEntry => ({
  id: `entry${start}`,
  status: "accepted",
  actor: { type: "person" },
  context: { key: "app" },
  start,
  end,
  timeZone: "UTC",
  corrected: false,
  ...extra,
});
const ranges = (events: ActivityEvent[], entries: TimeEntry[]) =>
  draftsFrom(buildSessions(events, { briefVisitMs: 0 }).sessions, entries).map((d) => [d.start, d.end]);

describe("draftsFrom", () => {
  const events = [event("a", 100), event("b", 200)];

  it("offers whole sessions when nothing is decided, and skips empty ones", () => {
    expect(ranges([...events, event("alone", 99_000_000)], [])).toEqual([[100, 200]]);
  });

  it.each([
    ["all of it", [entry(100, 200)], []],
    ["more than it", [entry(50, 250)], []],
    ["the start", [entry(50, 150)], [[150, 200]]],
    ["the end", [entry(150, 250)], [[100, 150]]],
    ["the middle", [entry(120, 140)], [[100, 120], [140, 200]]],
    ["two parts", [entry(100, 120), entry(180, 200)], [[120, 180]]],
    ["only its neighbors", [entry(0, 100), entry(200, 300)], [[100, 200]]],
    ["a deleted part", [entry(100, 150, { status: "deleted" })], [[150, 200]]],
  ])("leaves out %s when covered", (_name, entries, expected) => {
    expect(ranges(events, entries)).toEqual(expected);
  });

  it("offers only the new time when an earlier event arrives late", () => {
    expect(ranges([event("late", 40), ...events], [entry(100, 200)])).toEqual([[40, 100]]);
  });

  it("keeps the person's entries from hiding an agent's time", () => {
    const agent = { actor: { type: "agent" as const, id: "builder" } };
    const both = [...events, event("x", 100, agent), event("y", 200, agent)];
    expect(ranges(both, [entry(100, 200)])).toEqual([[100, 200]]);
    expect(ranges(both, [entry(100, 200), entry(100, 200, agent)])).toEqual([]);
  });
});

describe("isLong", () => {
  const item = (length: number, more: object = {}) =>
    ({ id: "a", status: "accepted", automatic: true, actor: { type: "person" }, context: { key: "app" }, start: 0, end: length, timeZone: "UTC", corrected: false, ...more }) as TimeEntry;

  it("points out recorded time that went on without a break", () => {
    expect(isLong(item(LONG_MS - 1))).toBe(false);
    expect(isLong(item(LONG_MS))).toBe(true);
  });

  it("does not question a person's decision, or an agent", () => {
    expect(isLong(item(LONG_MS, { automatic: false }))).toBe(false);
    expect(isLong(item(LONG_MS, { status: "deleted", automatic: false }))).toBe(false);
    expect(isLong(item(LONG_MS, { actor: { type: "agent", id: "claude" } }))).toBe(false);
  });
});
