import { describe, expect, it } from "vitest";
import { buildSessions, buildTimers, draftsFrom, isClockAhead, type Mark, type TimeEntry } from "../src/index.js";

const person = { type: "person" as const };
const base = { timeZone: "UTC", actor: person };
const start = (at: number, key = "app", extra: Partial<Mark> = {}) =>
  ({ id: `m${at}`, at, kind: "start", context: { key }, ...base, ...extra }) as Mark;
const stop = (at: number, extra: Partial<Mark> = {}) => ({ id: `m${at}`, at, kind: "stop", ...base, ...extra }) as Mark;
const shape = (marks: Mark[]) => buildTimers(marks).map((timer) => [timer.context.key, timer.start, timer.end]);

describe("buildTimers", () => {
  it("runs from start to stop, and has no end while running", () => {
    expect(shape([start(10), stop(20), start(30)])).toEqual([["app", 10, 20], ["app", 30, undefined]]);
  });

  it("stops the last timer when a new one starts", () => {
    expect(shape([start(10, "a"), start(20, "b"), stop(30)])).toEqual([["a", 10, 20], ["b", 20, 30]]);
  });

  it("ignores notes and a stop with nothing running", () => {
    const note = { id: "n", at: 12, kind: "note", text: "hi", ...base } as Mark;
    expect(shape([stop(5), start(10), note, stop(20), stop(25)])).toEqual([["app", 10, 20]]);
  });

  it("keeps a timer running through a pause in recording", () => {
    const pause = { id: "p", at: 12, kind: "pause", ...base } as Mark;
    expect(shape([start(10), pause, stop(20)])).toEqual([["app", 10, 20]]);
  });

  it("gives the same timers when offline marks arrive late", () => {
    const marks = [start(10, "a"), stop(20), start(30, "b"), start(40, "c")];
    expect(shape([...marks].reverse())).toEqual(shape(marks));
  });

  it("keeps each agent's timer apart from the person's", () => {
    const agent = { actor: { type: "agent" as const, id: "builder" } };
    expect(shape([start(10, "mine"), start(12, "theirs", agent), stop(20), stop(25, agent)])).toEqual([
      ["mine", 10, 20],
      ["theirs", 12, 25],
    ]);
  });

  it("never ends another timer than a stop was for", () => {
    const offline = [start(10, "a"), stop(40, { started: 10 } as Partial<Mark>)];
    expect(shape([start(20, "b"), stop(60, { started: 20 } as Partial<Mark>), ...offline])).toEqual([["a", 10, 20], ["b", 20, 60]]);
    expect(shape(offline)).toEqual([["a", 10, 40]]);
  });

  it("does not change its input", () => {
    const marks = [stop(20), start(10)];
    const copy = JSON.parse(JSON.stringify(marks));
    buildTimers(marks);
    expect(marks).toEqual(copy);
  });
});

describe("timers in review", () => {
  const event = (id: string, at: number) => ({ id, deviceId: "d", at, context: { key: "repo" }, ...base });
  const { sessions } = buildSessions([event("a", 0), event("b", 100)]);
  const drafts = (marks: Mark[], entries: TimeEntry[] = []) =>
    draftsFrom(sessions, entries, buildTimers(marks)).map((d) => [d.source, d.context.key, d.start, d.end]);
  const entry = { id: "e", status: "accepted" as const, corrected: false, context: { key: "x" }, ...base };

  it("replaces automatic sessions for the same time", () => {
    expect(drafts([start(20, "call"), stop(40)])).toEqual([
      ["timer", "call", 20, 40],
      ["activity", "repo", 0, 20],
      ["activity", "repo", 40, 100],
    ]);
  });

  it("holds back time under a running timer until it stops", () => {
    expect(drafts([start(20)])).toEqual([["activity", "repo", 0, 20]]);
  });

  it("offers only the part of a timer that was not reviewed", () => {
    expect(drafts([start(-50), stop(100)], [{ ...entry, start: 0, end: 100 }])).toEqual([["timer", "app", -50, 0]]);
  });
});

it("spots a clock that runs ahead", () => {
  expect(isClockAhead({ at: 1_000_000, receivedAt: 0 })).toBe(true);
  expect(isClockAhead({ at: 60_000, receivedAt: 0 })).toBe(false);
  expect(isClockAhead({ at: 60_000 })).toBe(false);
});
