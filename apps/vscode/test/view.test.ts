import type { Draft, Review, TimeEntry } from "@kavri/core";
import { describe, expect, it } from "vitest";
import { clock, contextFrom, dayView, lastGap, statusLabel } from "../src/view.js";

const MIN = 60_000;
const day = { start: 0, end: 24 * 60 * MIN };
const draft = (start: number, end: number, extra: Partial<Draft> = {}): Draft => ({
  id: `d${start}`,
  source: "activity",
  actor: { type: "person" },
  context: { key: "github.com/o/r", branch: "main" },
  start: start * MIN,
  end: end * MIN,
  timeZone: "UTC",
  ...extra,
});
const entry = (start: number, end: number, status: TimeEntry["status"]): TimeEntry => {
  const { source: _, ...rest } = draft(start, end);
  return { ...rest, id: `e${start}`, status, corrected: false };
};
const review = (drafts: Draft[], entries: TimeEntry[] = []): Review => ({ drafts, entries, running: [], notes: [], commits: [], rejected: 0 });

it("lists the person's day, newest first, without deleted or agent time", () => {
  const agent = draft(0, 500, { actor: { type: "agent", id: "a" } });
  const view = dayView(
    review([draft(60, 90), draft(100, 110, { source: "timer" }), agent], [entry(0, 20, "accepted"), entry(20, 50, "deleted")]),
    day,
    600 * MIN,
  );
  expect(view.lines.map((line) => [line.source, line.start / MIN, line.length / MIN])).toEqual([
    ["timer", 100, 10],
    ["activity", 60, 30],
    ["accepted", 0, 20],
  ]);
  expect([view.total, view.toReview, view.busyUntil]).toEqual([60 * MIN, 2, 110 * MIN]);
  expect(view.session).toBeUndefined();
});

it("names the task a line is for, if it is known", () => {
  const task = { id: "t", key: "BOOK-1", name: "Reminders", column: "done" as const, projectName: "Booking", repos: [], mine: true };
  const view = dayView(review([draft(0, 30, { taskId: "t" }), draft(40, 50, { taskId: "gone" })]), day, 600 * MIN, [task]);
  expect(view.lines.map((line) => line.task)).toEqual([undefined, { id: "t", key: "BOOK-1", name: "Reminders" }]);
});

it("shows the session that is still going, until it has been idle too long", () => {
  const data = review([draft(0, 30)]);
  expect(dayView(data, day, 45 * MIN).session?.length).toBe(30 * MIN);
  expect(dayView(data, day, 46 * MIN).session).toBeUndefined();
});

it("counts only the part of the day after midnight", () => {
  expect(dayView(review([draft(-30, 30)]), day, 60 * MIN).total).toBe(30 * MIN);
});

it("says when nothing is known yet", () => {
  expect(dayView(undefined, day, 0)).toMatchObject({ lines: [], busyUntil: 0 });
  expect(dayView(undefined, day, 0).total).toBeUndefined();
});

it("keeps the repo and branch for an unchanged suggestion only", () => {
  const here = { key: "github.com/o/r", branch: "main" };
  expect(contextFrom(" o/r ", here)).toBe(here);
  expect(contextFrom("github.com/o/r", here)).toBe(here);
  expect(contextFrom("o/r docs", here)).toEqual({ key: "o/r docs" });
  expect(contextFrom("Client call", undefined)).toEqual({ key: "Client call" });
  expect(contextFrom("  ", here)).toBeUndefined();
});

it("keeps labels from drawing icons or filling the status bar", () => {
  expect(statusLabel({ key: "$(error) x" })).toBe("$ (error) x");
  expect(statusLabel({ key: "x".repeat(60) })).toHaveLength(40);
  expect(clock(3_725_900)).toBe("01:02:05");
  expect(clock(-5)).toBe("00:00:00");
});

it("goes by the idle time the person chose", () => {
  const recorded = { ...review([draft(0, 30)]), idleMinutes: 45 };
  expect(dayView(recorded, day, 70 * MIN).session).toBeDefined();
  expect(dayView(recorded, day, 80 * MIN).session).toBeUndefined();
});

it("shows the person's own notes of the day, newest first", () => {
  const note = (at: number, text: string, actor: Draft["actor"] = { type: "person" }) => ({ id: text, at: at * MIN, text, actor });
  const data = { ...review([]), notes: [note(5, "one"), note(9, "two"), note(7, "robot", { type: "agent", id: "a" }), note(-5, "yesterday")] };
  expect(dayView(data, day, 60 * MIN).notes.map(({ text }) => text)).toEqual(["two", "one"]);
});

describe("the gap to ask about", () => {
  const work = [draft(0, 60, { taskId: "t" }), draft(105, 200)];
  const gapOf = (data: Partial<Review> = {}, settled: { start: number; end: number }[] = []) => lastGap({ ...review(work), ...data }, day, settled);
  const range = { start: 60 * MIN, end: 105 * MIN };

  it("is the latest one, with the work before it", () => {
    expect(gapOf()).toEqual({ ...range, away: false, before: { context: work[0]!.context, taskId: "t" } });
    expect(gapOf({ away: [range] })).toMatchObject({ away: true });
    expect(gapOf({ drafts: [...work, draft(230, 240)] })).toMatchObject({ start: 200 * MIN, end: 230 * MIN });
  });

  it("leaves out short and very long ones, and the end of the day", () => {
    expect(gapOf({ drafts: [draft(0, 60), draft(69, 100)] })).toBeUndefined();
    expect(gapOf({ drafts: [draft(0, 60), draft(301, 400)] })).toBeUndefined();
    expect(gapOf({ drafts: [draft(0, 60)] })).toBeUndefined();
  });

  it("leaves out what the person made or decided on", () => {
    for (const why of ["paused", "manual", "skipped", "off"] as const) expect(gapOf({ stops: [{ at: 60 * MIN, why }] })).toBeUndefined();
    expect(gapOf({ stops: [{ at: 60 * MIN, why: "closed" }] })).toBeDefined();
    expect(gapOf({}, [range])).toBeUndefined();
    expect(gapOf({ entries: [entry(60, 90, "deleted")] })).toBeUndefined();
    expect(gapOf({ running: [{ id: "r", actor: { type: "person" }, context: { key: "x" }, start: 70 * MIN, timeZone: "UTC" }] })).toBeUndefined();
  });

  it("does not count an agent's time as cover, or as work", () => {
    expect(gapOf({ drafts: [...work, draft(60, 105, { actor: { type: "agent", id: "a" } })] })).toMatchObject(range);
  });
});
