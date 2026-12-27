import type { Draft, Item, Review, TimeEntry } from "@kavri/core";
import { describe, expect, it } from "vitest";
import { planSave, undoOf, type SavePlan } from "../src/day.js";
import { blocksOf, gridOf, hoursShown, keyFrom, liveItems, ownTime, recentRange, repoFrom, tonesOf, TONES, weekOf, workDays } from "../src/week.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const person = { type: "person" as const };
const base = (start: number, end: number, key: string) => ({
  id: `${key}${start}`,
  actor: person,
  context: { key },
  start: start * MIN,
  end: end * MIN,
  timeZone: "UTC",
});
const draft = (start: number, end: number, key = "app", extra: Partial<Draft> = {}): Item => ({
  status: "draft",
  source: "activity",
  ...base(start, end, key),
  ...extra,
});
const entry = (start: number, end: number, key = "app", extra: Partial<TimeEntry> = {}): TimeEntry => ({
  status: "accepted",
  corrected: false,
  ...base(start, end, key),
  ...extra,
});

describe("weeks", () => {
  it("start on the day the person chose", () => {
    for (let firstDay = 0; firstDay < 7; firstDay++) {
      for (let day = 1; day <= 7; day++) {
        const date = new Date(2026, 2, day, 12);
        const week = weekOf(date, firstDay);
        expect(new Date(week[0]!.start).getDay()).toBe(firstDay);
        expect(date.getTime()).toBeGreaterThanOrEqual(week[0]!.start);
        expect(date.getTime()).toBeLessThan(week[6]!.end);
      }
    }
  });

  it("leave out weekend days in a work week, but never one with time or the open one", () => {
    const week = weekOf(new Date(2026, 0, 7), 0);
    const shown = (items: Item[], open?: number) => workDays(week, items, open).map(({ start }) => new Date(start).getDay());
    const saturday = week[6]!.start;
    const item = (status: "accepted" | "deleted") => ({ start: saturday + 3_600_000, end: saturday + 7_200_000, status }) as Item;
    expect(shown([])).toEqual([1, 2, 3, 4, 5]);
    expect(shown([item("accepted")])).toEqual([1, 2, 3, 4, 5, 6]);
    expect(shown([item("deleted")])).toEqual([1, 2, 3, 4, 5]);
    expect(shown([], week[0]!.start)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("start on Monday and join up, all year", () => {
    for (let day = 1; day <= 366; day++) {
      const date = new Date(2026, 0, day, 13);
      const week = weekOf(date, 1);
      expect(new Date(week[0]!.start).getDay()).toBe(1);
      expect(week.slice(1).map(({ start }) => start)).toEqual(week.slice(0, 6).map(({ end }) => end));
      expect(date.getTime()).toBeGreaterThanOrEqual(week[0]!.start);
      expect(date.getTime()).toBeLessThan(week[6]!.end);
    }
  });

  it("are whole in recent time, along with the month and yesterday", () => {
    const from = (month: number, day: number) => new Date(recentRange(new Date(2026, month, day, 9), 1).start);
    expect(from(5, 1)).toEqual(new Date(2026, 4, 31)); // Monday the 1st
    expect(from(6, 2)).toEqual(new Date(2026, 5, 29)); // Thursday the 2nd
    expect(from(5, 24)).toEqual(new Date(2026, 5, 1));
  });
});

describe("the calendar", () => {
  const day = weekOf(new Date(2026, 5, 10), 1)[2]!;
  const at = (hour: number) => (day.start + hour * HOUR) / MIN;

  it("cuts blocks at midnight", () => {
    const items = [draft(at(-1), at(1)), draft(at(9), at(10.5)), draft(at(23), at(26)), draft(at(25), at(26))];
    expect(blocksOf(items, day).map(({ from, to }) => [from, to])).toEqual([[0, 1], [9, 10.5], [23, 24]]);
  });

  it("shows working hours, and more only when needed", () => {
    expect(hoursShown([])).toEqual({ from: 8, to: 18 });
    expect(hoursShown(blocksOf([draft(at(6.5), at(7))], day))).toEqual({ from: 6, to: 18 });
    expect(hoursShown(blocksOf([draft(at(20), at(21))], day))).toEqual({ from: 8, to: 22 });
    expect(hoursShown(blocksOf([draft(at(23), at(26))], day))).toEqual({ from: 8, to: 24 });
  });

  it("adds up each label by day, without deleted time", () => {
    const days = weekOf(new Date(2026, 5, 10), 1).slice(2, 4);
    const items = [
      draft(at(9), at(10), "a"),
      entry(at(23), at(25), "b"),
      entry(at(12), at(13), "gone", { status: "deleted" }),
    ];
    expect(gridOf(items, days)).toEqual([
      { key: "b", days: [HOUR, HOUR], total: 2 * HOUR },
      { key: "a", days: [HOUR, 0], total: HOUR },
    ]);
  });
});

it("counts a running timer up to now, but not where time was already entered", () => {
  const review: Review = {
    drafts: [],
    entries: [entry(20, 30)],
    running: [{ id: "t", actor: person, context: { key: "call" }, start: 10 * MIN, timeZone: "UTC" }],
    notes: [],
    commits: [],
    rejected: 0,
  };
  expect(liveItems(review, 40 * MIN).map(({ start, end }) => [start / MIN, end / MIN])).toEqual([[10, 20], [30, 40]]);
  // A clock behind the server's must not give negative time.
  expect(liveItems(review, 5 * MIN)).toEqual([]);
});

it("counts a person's own time before it is saved, but not what waits for them, was deleted, or is an agent's", () => {
  const review = {
    drafts: [
      { ...draft(0, 2, "timer"), toAccept: false, projectId: "p" },
      { ...draft(10, 20, "waits"), toAccept: true },
      { ...draft(0, 9, "agent"), toAccept: false, actor: { type: "agent", id: "claude" } },
    ],
    entries: [entry(30, 40, "saved"), entry(50, 60, "gone", { status: "deleted" })],
    running: [{ id: "r", start: 70 * MIN, actor: person, context: { key: "runs" }, timeZone: "UTC", source: "timer", toAccept: false }],
  } as unknown as Review;
  const own = ownTime(review, "me", 75 * MIN);
  expect(own.map(({ key, start, end }) => [key, (end - start) / MIN]).sort()).toEqual([["runs", 5], ["saved", 10], ["timer", 2]]);
  expect(own.find(({ key }) => key === "timer")).toMatchObject({ personId: "me", projectId: "p" });
});

it("gives labels different colors until they run out", () => {
  const keys = Array.from({ length: TONES + 1 }, (_, index) => `label ${index}`);
  expect(new Set(tonesOf(keys.slice(1)).values()).size).toBe(TONES);
  expect(tonesOf(keys).size).toBe(TONES + 1);
  expect(tonesOf([...keys].reverse())).toEqual(tonesOf(keys));
});

it.each([
  ["github.com/a/b", "github.com/a/b"],
  ["A/B", "github.com/a/b"],
  [" Client call ", "Client call"],
  ["Plan: next week", "Plan: next week"],
  ["https://me:secret@github.com/X/Y.git", "github.com/x/y"],
  ["git@github.com:X/Y.git", "github.com/x/y"],
  ["ftp://me:secret@example.com/x", undefined],
  ["  ", undefined],
])("reads %j as %j", (typed, key) => {
  expect(keyFrom(typed, ["github.com/a/b"])).toBe(key);
});

it.each([
  ["acme/app", "github.com/acme/app"],
  ["Acme/App.js", "github.com/acme/app.js"],
  ["github.com/Acme/App", "github.com/acme/app"],
  ["local/app", "local/app"],
  ["design/ux", "design/ux"],
  ["gitlab.com/group", "gitlab.com/group"],
  ["Client call", "Client call"],
  ["https://github.com/Acme/App.git", "github.com/acme/app"],
])("finds the repo in %s", (typed, key) => {
  expect(repoFrom(typed, ["design/ux"])).toBe(key);
});

describe("saving time", () => {
  const options = { now: 1000 * MIN, timeZone: "Europe/Oslo", newId: () => "new" };
  const save = (target: Item | undefined, start: number, end: number, around: Item[], key = "app"): SavePlan =>
    planSave(target, { context: { key }, start: start * MIN, end: end * MIN }, around, options);

  it("adds time as the person's own", () => {
    expect(save(undefined, 10, 20, [], "Call")).toEqual({
      change: { saved: entry(10, 20, "Call", { id: "new", timeZone: "Europe/Oslo", corrected: true }), before: [] },
      replaces: [],
      covered: 0,
      cut: [],
    });
  });

  it("shows a running timer with its project, and as waiting only if that needs review", () => {
    const timer = { ...base(0, 0, "app"), projectId: "p" };
    const { end: _, ...running } = timer;
    const live = (extra: object) => liveItems({ running: [{ ...running, ...extra }], entries: [] } as unknown as Review, 10 * MIN);
    expect(live({ toAccept: true })).toMatchObject([{ projectId: "p", toAccept: true, end: 10 * MIN }]);
    expect(live({})).toMatchObject([{ projectId: "p", toAccept: false }]);
  });

  it("takes the place of time that was accepted by itself", () => {
    const own = entry(0, 60, "app", { automatic: true });
    expect(save(undefined, 10, 20, [own], "Call")).toMatchObject({ replaces: [], covered: 10 * MIN, cut: [], change: { before: [own] } });
  });

  it("deletes what is cut off, so it is not accepted again", () => {
    const own = entry(10, 60, "app", { automatic: true });
    const parts = (plan: SavePlan) => ("cut" in plan ? plan.cut.map(({ start, end, status, automatic }) => [start / MIN, end / MIN, status, automatic]) : plan);
    expect(parts(save(own, 20, 50, [own]))).toEqual([[10, 20, "deleted", true], [50, 60, "deleted", true]]);
    expect(parts(save(own, 70, 80, [own]))).toEqual([[10, 60, "deleted", true]]);
    expect(parts(save(own, 5, 70, [own]))).toEqual([]);
  });

  it("refuses time that ends before it starts, or has not happened", () => {
    expect(save(undefined, 20, 20, [])).toEqual({ problem: "order" });
    expect(save(undefined, 990, 1001, [])).toEqual({ problem: "future" });
  });

  it("never covers another decision, but leaves agents alone", () => {
    const other = entry(15, 30);
    expect(save(undefined, 10, 20, [other])).toEqual({ problem: "overlap", with: other });
    expect(save(undefined, 10, 15, [other])).toHaveProperty("change");
    expect(save(undefined, 10, 20, [{ ...other, actor: { type: "agent", id: "bot" } }])).toHaveProperty("change");
  });

  it("uses deleted time again only when it covers all of it", () => {
    const gone = entry(12, 18, "gone", { status: "deleted" });
    expect(save(undefined, 10, 20, [gone])).toMatchObject({ replaces: ["gone12"], change: { before: [gone] } });
    expect(save(undefined, 15, 20, [gone])).toEqual({ problem: "overlap", with: gone });
  });

  it("says how much recorded time it takes the place of, apart from its own", () => {
    const own = draft(10, 20);
    expect(save(own, 10, 25, [own, draft(20, 60, "b")])).toMatchObject({
      covered: 5 * MIN,
      change: { saved: { id: "new", start: 10 * MIN, end: 25 * MIN, corrected: true }, before: [] },
    });
    // The draft can have a new ID by the time it is saved.
    expect(save(own, 10, 15, [{ ...own, id: "other" }])).toMatchObject({ covered: 0 });
  });

  it("does not call saving an unchanged draft a correction", () => {
    expect(save(draft(10, 20), 10, 20, [])).toMatchObject({ change: { saved: { corrected: false } } });
  });

  it("keeps an entry's ID, and what it was", () => {
    const old = entry(10, 20);
    expect(save(old, 10, 15, [old])).toMatchObject({ change: { saved: { id: old.id, end: 15 * MIN }, before: [old] } });
  });
});

describe("undo", () => {
  const old = entry(10, 20);
  const gone = entry(20, 30, "gone", { status: "deleted" });
  it("removes what was new, and puts back what was there", () => {
    expect(undoOf({ saved: entry(0, 5), before: [] })).toEqual({ remove: ["app0"], restore: [] });
    expect(undoOf({ before: [old] })).toEqual({ remove: [], restore: [old] });
    expect(undoOf({ saved: entry(10, 30, "m"), before: [old, gone] })).toEqual({ remove: ["m10"], restore: [old, gone] });
  });
  it("shrinks a changed entry before putting back its neighbors", () => {
    expect(undoOf({ saved: { ...old, end: 30 * MIN }, before: [gone, old] })).toEqual({ remove: [], restore: [old, gone] });
  });
});
