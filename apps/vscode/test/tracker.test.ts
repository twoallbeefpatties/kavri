import { buildTimers, Tracker, type NewMark } from "@kavri/core";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SharedState } from "../src/shared-state.js";

const MIN = 60_000;
const app = { key: "app", branch: "main" };
let folder: string;
let path: string;
let now: number;
let marks: NewMark[];
let tracker: Tracker;

/** A second one is a second window: same file, nothing else in common. */
const open = () =>
  new Tracker({
    state: new SharedState(path),
    save: (mark) => marks.push(mark),
    newId: () => `m${marks.length}`,
    now: () => now,
    timeZone: () => "UTC",
  });
const work = (minutes: number) => {
  for (let i = 0; i < minutes; i++) {
    now += MIN;
    tracker.working();
  }
};
const kinds = () => marks.map((mark) => mark.kind);

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "kavri-state-"));
  path = join(folder, "state.json");
  now = 1_000 * MIN;
  marks = [];
  tracker = open();
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe("timers", () => {
  it("starts and stops, and other windows see it", () => {
    tracker.start(app);
    expect(open().running).toMatchObject({ context: app, start: now });
    now += 5 * MIN;
    open().stop();
    expect(tracker.running).toBeUndefined();
    expect(buildTimers(marks)).toMatchObject([{ context: app, start: 1_000 * MIN, end: 1_005 * MIN }]);
  });

  it("keeps the task a timer was started for", () => {
    tracker.start(app, now, "t1");
    expect(marks[0]).toMatchObject({ kind: "start", context: app, taskId: "t1" });
    expect(open().running).toMatchObject({ taskId: "t1" });
    tracker.start(app);
    expect(marks[1]).not.toHaveProperty("taskId");
    expect(tracker.running).not.toHaveProperty("taskId");
  });

  it("takes the server's answer about timers from other devices", () => {
    const timer = { id: "x", actor: { type: "person" as const }, context: { key: "call" }, start: 5, timeZone: "UTC" };
    tracker.sync(timer);
    expect(open().running).toEqual(timer);
    tracker.sync(undefined);
    expect(tracker.running).toBeUndefined();
    expect(marks).toEqual([]);
  });
});

describe("pausing", () => {
  it("ends the session once, and only if there is one", () => {
    tracker.pause();
    expect([tracker.paused, kinds()]).toEqual([true, []]);
    tracker.resume();
    tracker.recorded();
    tracker.pause();
    open().endSession("skipped");
    expect([open().paused, kinds()]).toEqual([true, ["pause"]]);
  });

  it("does not outlast automatic mode", () => {
    tracker.recorded();
    tracker.pause();
    tracker.becameManual();
    expect(tracker.paused).toBe(false);
  });
});

describe("being away", () => {
  it("is noticed after 15 minutes, from when the person was last seen", () => {
    work(1);
    tracker.start(app);
    work(3);
    const left = now;
    now += 14 * MIN;
    expect(tracker.awaySince()).toBeUndefined();
    now += MIN;
    expect(tracker.awaySince()).toBe(left);
    tracker.working();
    expect(tracker.awaySince()).toBeUndefined();
  });

  it("leaves alone a timer started somewhere else in the meantime", () => {
    work(1);
    now += 20 * MIN;
    tracker.sync({ id: "x", actor: { type: "person" }, context: app, start: now, timeZone: "UTC" });
    now += 60 * MIN;
    expect(tracker.awaySince()).toBeUndefined();
  });

  it("counts work in any window", () => {
    work(1);
    tracker.start(app);
    work(1);
    now += 14 * MIN;
    open().working();
    now += 14 * MIN;
    expect(tracker.awaySince()).toBeUndefined();
  });
});

describe("the reminder to start a timer", () => {
  it("comes once per stretch of work, with the time it began", () => {
    work(10);
    expect(tracker.untimedSince(10, 0)).toBeUndefined();
    work(1);
    expect(tracker.untimedSince(10, 0)).toBe(1_001 * MIN);
    work(20);
    expect(open().untimedSince(10, 0)).toBeUndefined();

    now += 10 * MIN;
    work(11);
    expect(tracker.untimedSince(10, 0)).toBe(now - 10 * MIN);
  });

  it("never reaches back over a timer, recorded time, or the switch to manual", () => {
    work(20);
    tracker.stop();
    work(5);
    expect(tracker.untimedSince(5, 0)).toBe(now - 5 * MIN);
    work(10);
    expect(tracker.untimedSince(5, now - 6 * MIN)).toBe(now - 6 * MIN);
    tracker.becameManual();
    work(4);
    expect(tracker.untimedSince(5, 0)).toBeUndefined();
  });

  it("does not come while a timer runs, when turned off, or right after sleep", () => {
    work(20);
    expect(tracker.untimedSince(0, 0)).toBeUndefined();
    tracker.start(app);
    expect(tracker.untimedSince(5, 0)).toBeUndefined();
    tracker.sync(undefined);
    now += 8 * 60 * MIN;
    expect(tracker.untimedSince(5, 0)).toBeUndefined();
  });
});

it("starts over from a damaged file, and keeps the file private", () => {
  writeFileSync(path, '{"paused": tr');
  expect(tracker.paused).toBe(false);
  tracker.pause();
  expect(open().paused).toBe(true);
  if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
});

describe("saying why recording stopped", () => {
  let knows: boolean;
  const start = () =>
    new Tracker({ state: new SharedState(path), save: (mark) => marks.push(mark), newId: () => `m${marks.length}`, now: () => now, reportsAway: () => true, reportsStops: () => knows });
  beforeEach(() => {
    knows = true;
    tracker = start();
    tracker.observe(now, true);
    tracker.recorded();
    tracker.working();
  });

  it("gives the reason, but not to a server that would refuse it", () => {
    tracker.pause();
    tracker.recorded();
    tracker.endSession("skipped");
    tracker.recorded();
    tracker.becameManual();
    knows = false;
    tracker.recorded();
    tracker.pause();
    expect(marks.map((mark) => mark.kind === "pause" && mark.reason)).toEqual(["paused", "skipped", "manual", undefined]);
  });

  it("says when VS Code was last open, once it is open again after a while", () => {
    const seen = now;
    now += 20 * MIN;
    start().observe(now, true);
    expect(marks).toMatchObject([{ kind: "closed", at: seen }]);
  });

  it("says nothing about a reload, a second window, or an older server", () => {
    now += MIN;
    start().observe(now, true);
    knows = false;
    now += 20 * MIN;
    start().observe(now, true);
    expect(marks).toEqual([]);
  });
});

describe("telling the server about breaks", () => {
  let knows: boolean;
  beforeEach(() => {
    knows = true;
    tracker = new Tracker({ state: new SharedState(path), save: (mark) => marks.push(mark), newId: () => `m${marks.length}`, now: () => now, reportsAway: () => knows });
    tracker.observe(now, true);
    tracker.recorded();
    tracker.working();
  });
  const told = () => marks.map(({ kind, at }) => [kind, at / MIN - 1_000]);
  /** Looks once a minute while nobody touches anything. */
  const leave = (minutes: number) => {
    const input = now;
    for (let i = 0; i < minutes; i++) {
      now += MIN;
      tracker.observe(input, false);
    }
  };

  it("says once when the person left, and when they came back", () => {
    leave(10);
    expect(told()).toEqual([["away", 0]]);
    tracker.observe(now, false);
    expect(told()).toEqual([["away", 0], ["back", 10]]);
  });

  it("says nothing about short pauses, or to a server that would refuse it", () => {
    leave(1);
    tracker.observe(now, false);
    expect(told()).toEqual([]);
    knows = false;
    leave(10);
    expect(told()).toEqual([]);
  });

  it("says nothing about the rest of the day", () => {
    for (let i = 0; i < 130; i++) {
      now += MIN;
      tracker.observe(now, false);
    }
    leave(10);
    expect(told()).toEqual([]);
  });

  it("asks once about a long break while a timer ran, and not about time in other apps", () => {
    now += MIN;
    tracker.start(app);
    for (let i = 0; i < 30; i++) {
      now += MIN;
      tracker.observe(now, false);
    }
    tracker.working();
    expect(tracker.takeBreak()).toBeUndefined();
    const from = now;
    leave(20);
    expect(tracker.awaySince()).toBe(from);
    tracker.observe(now, false);
    tracker.working();
    expect(tracker.takeBreak()).toEqual({ from, to: now });
    expect(tracker.takeBreak()).toBeUndefined();
  });
});

describe("pausing for a while", () => {
  it("ends by itself, in every window", () => {
    tracker.pause(30);
    expect([open().paused, open().pausedUntil]).toEqual([true, now + 30 * MIN]);
    now += 29 * MIN;
    expect(tracker.paused).toBe(true);
    now += MIN;
    expect([tracker.paused, tracker.pausedUntil]).toEqual([false, undefined]);
  });

  it("lasts until resumed without a time, also after one that had a time", () => {
    tracker.pause(30);
    tracker.pause();
    now += 600 * MIN;
    expect(tracker.paused).toBe(true);
    tracker.resume();
    expect(tracker.paused).toBe(false);
  });

  it("is pointed out once, after 30 minutes of work without a break", () => {
    work(60);
    tracker.pause();
    work(29);
    expect(tracker.forgotPause(30)).toBe(false);
    now += 20 * MIN;
    expect(tracker.forgotPause(30)).toBe(false);
    work(30);
    expect(tracker.forgotPause(30)).toBe(false);
    work(1);
    expect(tracker.forgotPause(30)).toBe(true);
    work(60);
    expect(open().forgotPause(30)).toBe(false);
  });

  it("is not pointed out when it ends by itself", () => {
    tracker.pause(120);
    work(60);
    expect(tracker.forgotPause(30)).toBe(false);
  });
});

describe("filling a gap", () => {
  it("adds a timer that is over, and leaves the running one alone", () => {
    const running = tracker.start(app);
    tracker.add({ start: now - 60 * MIN, end: now - 15 * MIN }, { key: "Call" }, "t1");
    expect(tracker.running).toMatchObject({ context: app, start: running });
    expect(buildTimers(marks)).toMatchObject([{ context: { key: "Call" }, taskId: "t1", start: now - 60 * MIN + 1, end: now - 15 * MIN - 1 }, { context: app }]);
  });

  it("fits between a timer that stopped and one that started at those very moments, in any order", () => {
    tracker.start(app);
    now += 10 * MIN;
    tracker.stop();
    const gap = { start: now, end: now + 30 * MIN };
    now = gap.end;
    tracker.start(app);
    tracker.add(gap, { key: "Call" });
    for (const order of [marks, [...marks].reverse()]) {
      expect(buildTimers(order).map((timer) => [timer.context.key, timer.end && Math.round((timer.end - timer.start) / MIN)])).toEqual([["app", 10], ["Call", 30], ["app", undefined]]);
    }
  });

  it("remembers what was decided for a day, in every window", () => {
    tracker.settle({ start: now - 20 * MIN, end: now });
    expect(open().settled).toHaveLength(1);
    now += 25 * 60 * MIN;
    tracker.settle({ start: now - 20 * MIN, end: now });
    expect(open().settled).toEqual([{ start: now - 20 * MIN, end: now }]);
  });
});
