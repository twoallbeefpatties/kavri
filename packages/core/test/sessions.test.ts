import { describe, expect, it } from "vitest";
import { buildSessions, type ActivityEvent } from "../src/index.js";

const MIN = 60_000;
const T0 = Date.UTC(2026, 0, 5, 15);
let n = 0;

function event(minute: number, key = "app", extra: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    id: `e${String(n++).padStart(4, "0")}`,
    deviceId: "laptop",
    at: T0 + minute * MIN,
    timeZone: "America/Chicago",
    actor: { type: "person" },
    context: { key, branch: "main" },
    ...extra,
  };
}

/** Sessions as [context, start minute, end minute]. */
const shape = (events: ActivityEvent[], options = {}) =>
  buildSessions(events, options).sessions.map((s) => [
    s.context.key,
    (s.start - T0) / MIN,
    (s.end - T0) / MIN,
  ]);

describe("a pause", () => {
  const paused = (events: ActivityEvent[], ...pauses: { at: number; actor: ActivityEvent["actor"] }[]) =>
    buildSessions(events, {}, pauses).sessions.map((s) => [s.context.key, (s.start - T0) / MIN, (s.end - T0) / MIN]);
  const at = (minute: number, actor: ActivityEvent["actor"] = { type: "person" }) => ({ at: T0 + minute * MIN, actor });

  it("ends the session, however soon work starts again", () => {
    expect(paused([event(0), event(5), event(9), event(10)], at(5))).toEqual([["app", 0, 5], ["app", 9, 10]]);
    expect(paused([event(0), event(5), event(9)], at(6))).toEqual([["app", 0, 5], ["app", 9, 9]]);
  });

  it("does not lead to time being added to other work", () => {
    expect(paused([event(0, "a"), event(5, "b"), event(6, "b")], at(1))).toEqual([["a", 0, 0], ["b", 5, 6]]);
  });

  it("changes nothing before or after the activity, or for someone else", () => {
    const events = [event(0), event(5)];
    expect(paused(events, at(-1), at(5), at(9), at(2, { type: "agent", id: "x" }))).toEqual([["app", 0, 5]]);
  });

  it("works several times, in any order", () => {
    expect(paused([event(0), event(2), event(4), event(6)], at(5), at(1))).toEqual([
      ["app", 0, 0],
      ["app", 2, 4],
      ["app", 6, 6],
    ]);
  });
});

describe("buildSessions", () => {
  it("returns nothing for no activity", () => {
    expect(buildSessions([])).toEqual({ sessions: [], gaps: [], rejected: [] });
  });

  it("joins steady activity", () => {
    expect(shape([event(0), event(5), event(12)])).toEqual([["app", 0, 12]]);
  });

  it("continues at exactly the idle timeout and ends just past it", () => {
    expect(shape([event(0), event(15)])).toEqual([["app", 0, 15]]);
    expect(shape([event(0), event(15.01)])).toHaveLength(2);
  });

  it("ends at the last activity and reports the idle gap", () => {
    const { sessions, gaps } = buildSessions([event(0), event(10), event(40), event(50)]);
    expect(sessions.map((s) => (s.end - s.start) / MIN)).toEqual([10, 10]);
    expect(gaps).toEqual([
      {
        start: T0 + 10 * MIN,
        end: T0 + 40 * MIN,
        beforeSessionId: sessions[0]!.id,
        afterSessionId: sessions[1]!.id,
      },
    ]);
  });

  it("respects a custom idle timeout", () => {
    expect(shape([event(0), event(10)], { idleTimeoutMs: 5 * MIN })).toHaveLength(2);
    // A limit that changed at minute 60 leaves earlier time as it was.
    const events = [event(0), event(20), event(80), event(100)];
    const [t0] = events.map(({ at }) => at);
    expect(shape(events, { idleTimeoutMs: (at: number) => (at >= t0! + 60 * MIN ? 30 : 15) * MIN })).toHaveLength(3);
  });

  it("switches repos without losing or double counting time", () => {
    expect(shape([event(0, "a"), event(10, "a"), event(14, "b"), event(30, "b"), event(25, "b")])).toEqual([
      ["a", 0, 14],
      ["b", 14, 30],
    ]);
  });

  it("starts a new session when the branch changes", () => {
    const other = event(5, "app", { context: { key: "app", branch: "feature" } });
    expect(shape([event(0), other, event(10, "app", { context: other.context })])).toEqual([
      ["app", 0, 5],
      ["app", 5, 10],
    ]);
  });

  it("folds in a quick look at another repo", () => {
    expect(shape([event(0, "a"), event(10, "a"), event(10.5, "b"), event(11, "a"), event(20, "a")])).toEqual([
      ["a", 0, 20],
    ]);
  });

  it("keeps a longer visit separate", () => {
    expect(shape([event(0, "a"), event(10, "b"), event(12, "a"), event(20, "a")])).toHaveLength(3);
  });

  it("does not fold a visit across an idle gap", () => {
    expect(shape([event(0, "a"), event(5, "b"), event(60, "a"), event(65, "a")])).toEqual([
      ["a", 0, 5],
      ["b", 5, 5],
      ["a", 60, 65],
    ]);
  });

  it("gives the same result for shuffled and repeated events", () => {
    const events = [event(0), event(5), event(9, "b"), event(20, "b"), event(60)];
    const shuffled = [events[3]!, events[0]!, events[4]!, events[2]!, events[1]!, events[0]!];
    expect(buildSessions(shuffled)).toEqual(buildSessions(events));
  });

  it("counts two devices once", () => {
    const { sessions } = buildSessions([
      event(0),
      event(2, "app", { deviceId: "desktop" }),
      event(4),
      event(6, "app", { deviceId: "desktop" }),
    ]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ end: T0 + 6 * MIN, deviceIds: ["laptop", "desktop"] });
  });

  it("keeps agent time apart from the person's", () => {
    const agent = { actor: { type: "agent" as const, id: "builder" } };
    const { sessions, gaps } = buildSessions([
      event(0),
      event(1, "app", agent),
      event(10),
      event(12, "app", agent),
      event(60, "app", agent),
    ]);
    expect(sessions.map((s) => [s.actor.type, (s.end - s.start) / MIN])).toEqual([
      ["person", 10],
      ["agent", 11],
      ["agent", 0],
    ]);
    expect(gaps).toEqual([]);
  });

  it("reports events from a clock that runs ahead", () => {
    const ahead = event(90, "app", { receivedAt: T0 + 10 * MIN });
    const slightlyAhead = event(10, "app", { receivedAt: T0 + 9 * MIN });
    const { sessions, rejected } = buildSessions([event(0), slightlyAhead, ahead]);
    expect(rejected).toEqual([{ event: ahead, reason: "clock-ahead" }]);
    expect(sessions[0]!.end).toBe(T0 + 10 * MIN);
  });

  it("accepts work uploaded long after it happened", () => {
    const { rejected } = buildSessions([event(0, "app", { receivedAt: T0 + 5000 * MIN })]);
    expect(rejected).toEqual([]);
  });

  it("reports invalid times and refuses invalid settings", () => {
    expect(buildSessions([event(NaN)]).rejected[0]!.reason).toBe("invalid-time");
    expect(() => buildSessions([], { idleTimeoutMs: -1 })).toThrow(RangeError);
  });

  it("does not change its input", () => {
    const events = [event(5), event(0)];
    const copy = JSON.parse(JSON.stringify(events));
    buildSessions(events);
    expect(events).toEqual(copy);
  });
});
