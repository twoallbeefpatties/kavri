import { dayRange, formatDuration, itemsOf, total, type Draft, type Item, type TimeEntry } from "@kavri/core";
import { describe, expect, it } from "vitest";
import { bulkEdited, decide, foldCommits, gapChoices, gapsOf, joins, keyStep, linesOf, mergedEntry, nextClock, openMeetings, planMerge, splitItem } from "../src/day.js";

const MIN = 60_000;
const id = () => "new";
const base = (start: number, end: number, key: string) => ({
  id: `${key}${start}`,
  actor: { type: "person" as const },
  context: { key, branch: "main" },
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
const agent = { actor: { type: "agent" as const, id: "builder" } };

it("covers whole local days, including those with a clock change", () => {
  for (let day = 1; day <= 365; day++) {
    const { start, end } = dayRange(new Date(2026, 0, day, 13));
    expect([new Date(start).getHours(), new Date(end).getHours()]).toEqual([0, 0]);
    expect(new Date(end - 1).getDate()).toBe(new Date(start).getDate());
  }
});

it("orders the day and counts only time inside it, without deleted time", () => {
  const items = itemsOf({
    drafts: [
      { ...base(50, 70, "late"), source: "timer" },
      { ...base(-10, 5, "early"), source: "activity" },
    ],
    entries: [entry(10, 20), entry(30, 40, "gone", { status: "deleted" })],
    running: [],
    notes: [],
    commits: [],
    rejected: 0,
  });
  expect(items.map((item) => item.context.key)).toEqual(["early", "app", "gone", "late"]);
  expect(total(items, { start: 0, end: 60 * MIN })).toBe(25 * MIN);
});

it("puts three or more commits in a row behind one line, and leaves fewer as they are", () => {
  const commit = (at: number) => ({ id: `c${at}`, at: at * MIN, context: { key: "app" }, subject: "" });
  const note = { id: "n", at: 13 * MIN, actor: { type: "person" as const }, text: "" };
  const lines = linesOf([draft(0, 60)], [note], [11, 12, 14, 15, 16].map(commit));
  expect(foldCommits(lines).map((line) => (line.type === "commits" ? line.lines.map(({ commit }) => commit.id) : line.type))).toEqual([
    "item",
    "commit",
    "commit",
    "note",
    ["c14", "c15", "c16"],
  ]);
  expect(foldCommits([])).toEqual([]);
});

it("places gaps between items, and notes with the work they belong to", () => {
  const note = (at: number) => ({ id: `n${at}`, at: at * MIN, actor: { type: "person" as const }, text: "" });
  const lines = linesOf([draft(10, 20), draft(20, 30, "b"), draft(60, 70, "c")], [5, 15, 25, 40, 65, 90].map(note));
  expect(
    lines.map((line) =>
      line.type === "item" ? line.item.context.key : line.type === "gap" ? line.length / MIN : line.type === "note" ? line.note.id : line.type === "commit" ? line.commit.id : line.type,
    ),
  ).toEqual(["n5", "app", "n15", "b", "n25", 30, "n40", "c", "n65", "n90"]);
  expect(linesOf([], [note(5)])).toHaveLength(1);
  const commit = { id: "abc", at: 6 * MIN, context: { key: "app" }, subject: "Fix it" };
  expect(linesOf([], [note(5), note(7)], [commit]).map((line) => line.type)).toEqual(["note", "commit", "note"]);
});

describe("decide", () => {
  it("turns an accepted draft into a new entry", () => {
    expect(decide(draft(0, 10), { status: "accepted" }, id)).toEqual(entry(0, 10, "app", { id: "new" }));
  });

  it("marks relabeled and deleted time as corrected, and remembers it", () => {
    const relabeled = decide(draft(0, 10), { status: "accepted", context: { key: "other" } }, id);
    expect(relabeled).toMatchObject({ context: { key: "other" }, corrected: true });
    expect(decide(relabeled, { status: "accepted" }, id).corrected).toBe(true);
    expect(decide(entry(0, 10), { status: "deleted" }, id)).toMatchObject({ id: "app0", corrected: true });
  });

  it("does not call an unchanged label a correction", () => {
    const same = { status: "accepted" as const, context: { key: "app", branch: "main" } };
    expect(decide(draft(0, 10), same, id).corrected).toBe(false);
  });
});

describe("merge", () => {
  it("covers everything in between, and says how much idle time it adds", () => {
    const all = [draft(0, 10), entry(10, 15, "b"), draft(40, 60), draft(60, 70, "after"), draft(0, 70, "x", agent)];
    const plan = planMerge([all[0]!, all[2]!], all)!;
    expect(plan).toMatchObject({ range: { start: 0, end: 60 * MIN }, idle: 25 * MIN });
    expect(plan.covered).toEqual(all.slice(0, 3));
    expect(plan.contexts.map((context) => context.key)).toEqual(["app", "b"]);
    expect(mergedEntry(plan, plan.contexts[0]!, id)).toEqual({
      entry: entry(0, 60, "app", { id: "new", corrected: true }),
      replaces: ["b10"],
    });
  });

  it("counts deleted time in between as added", () => {
    const all = [draft(0, 10), entry(10, 20, "gone", { status: "deleted" }), draft(20, 30)];
    const plan = planMerge([all[0]!, all[2]!], all)!;
    expect(plan.idle).toBe(10 * MIN);
    expect(plan.contexts).toHaveLength(1);
    expect(mergedEntry(plan, plan.contexts[0]!, id).replaces).toEqual(["gone10"]);
  });

  it("refuses one item, or a person with an agent", () => {
    const one = draft(0, 10);
    expect(planMerge([one], [one])).toBeUndefined();
    const other = draft(20, 30, "app", agent);
    expect(planMerge([one, other], [one, other])).toBeUndefined();
  });
});

it.each([
  [0, "0m"],
  [20_000, "<1m"],
  [59.6 * MIN, "1h 00m"],
  [65 * MIN, "1h 05m"],
])("formats %d ms as %s", (ms, text) => {
  expect(formatDuration(ms)).toBe(text);
});

it("offers the work on either side of a gap, once if it is the same", () => {
  const [a, b] = [draft(0, 10), draft(20, 30)];
  expect(gapChoices(a, b)).toEqual([a]);
  expect(gapChoices(a, draft(20, 30, "app", { taskId: "t" }))).toHaveLength(2);
  expect(gapChoices(a, draft(20, 30, "b"))).toHaveLength(2);
});

it("splits an item into two that cover the same time", () => {
  let next = 0;
  const newId = () => `new${next++}`;
  const second = { context: { key: "call" }, links: { projectId: "p" } };
  const item = entry(0, 60, "app", { taskId: "t", projectId: "q", workTypeId: "w" });
  const [first, rest] = splitItem(item, 25 * MIN, second, newId);
  expect(first).toMatchObject({ id: item.id, start: 0, end: 25 * MIN, taskId: "t", projectId: "q", workTypeId: "w", corrected: true });
  expect(rest).toMatchObject({ id: "new0", status: "accepted", start: 25 * MIN, end: 60 * MIN, context: { key: "call" }, projectId: "p", corrected: true });
  expect(rest).not.toHaveProperty("taskId");
  expect(splitItem(draft(0, 60), 25 * MIN, second, newId).map(({ id, status }) => [id, status])).toEqual([["new1", "accepted"], ["new2", "accepted"]]);
});

it("finds a clock time after the start, on the next day if it has to", () => {
  const start = new Date(2026, 0, 5, 23, 30).getTime();
  expect(nextClock(start, "23:45")).toBe(new Date(2026, 0, 5, 23, 45).getTime());
  expect(nextClock(start, "00:15")).toBe(new Date(2026, 0, 6, 0, 15).getTime());
});

describe("keys on the timesheet", () => {
  const date = new Date(2026, 11, 16);
  const now = new Date(2026, 11, 24, 9);

  it("steps a week, or a day where one day shows", () => {
    expect(keyStep("ArrowLeft", "calendar", date, now)).toEqual(new Date(2026, 11, 9));
    expect(keyStep("ArrowRight", "week", date, now)).toEqual(new Date(2026, 11, 23));
    expect(keyStep("ArrowLeft", "day", date, now)).toEqual(new Date(2026, 11, 15));
  });

  it("comes back to today, and leaves other keys alone", () => {
    expect(keyStep("t", "day", date, now)).toBe(now);
    expect(keyStep("a", "day", date, now)).toBeUndefined();
  });
});

it("offers to join only touching time of the same person for the same work", () => {
  expect(joins(draft(10, 20), entry(20, 30))).toBe(true);
  expect(joins(draft(10, 20), draft(21, 30))).toBe(false);
  expect(joins(draft(10, 20), draft(20, 30, "other"))).toBe(false);
  expect(joins(draft(10, 20), entry(20, 30, "app", { projectId: "p" }))).toBe(false);
  expect(joins(draft(10, 20), draft(20, 30, "app", agent))).toBe(false);
  expect(joins(entry(10, 20, "app", { status: "deleted" }), draft(20, 30))).toBe(false);
});

describe("meetings", () => {
  const meeting = (start: number, end: number, title?: string) => ({ start: start * MIN, end: end * MIN, ...(title && { title }) });

  it("are offered only where there is no time, and once they are over", () => {
    expect(openMeetings([meeting(10, 40, "Standup")], [meeting(0, 5)], 60 * MIN)).toEqual([meeting(10, 40, "Standup")]);
    expect(openMeetings([meeting(10, 40)], [meeting(20, 25)], 60 * MIN)).toEqual([meeting(10, 20), meeting(25, 40)]);
    expect(openMeetings([meeting(10, 40)], [meeting(0, 50)], 60 * MIN)).toEqual([]);
    expect(openMeetings([meeting(10, 40)], [meeting(11, 60)], 60 * MIN)).toEqual([]);
    expect(openMeetings([meeting(10, 40)], [], 39 * MIN)).toEqual([]);
  });

  it("at the same time are never offered twice", () => {
    const open = openMeetings([meeting(20, 50, "b"), meeting(10, 40, "a")], [], 60 * MIN);
    expect(open).toEqual([meeting(10, 40, "a"), meeting(40, 50, "b")]);
  });

  it("belong to the gap they are in, or get a line of their own", () => {
    const lines = linesOf([draft(10, 20), draft(60, 70)], [], [], [meeting(0, 8), meeting(30, 45), meeting(80, 90)]);
    expect(lines.map(({ type }) => type)).toEqual(["meeting", "item", "gap", "item", "meeting"]);
    expect(lines[2]).toMatchObject({ meetings: [meeting(30, 45)] });
    expect(linesOf([], [], [], [meeting(1, 5)])).toEqual([{ type: "meeting", meeting: meeting(1, 5) }]);
  });
});

it("changes many items at once, and leaves the rest of each as it was", () => {
  const id = () => "new";
  const task = { id: "t", projectId: "p" } as Parameters<typeof bulkEdited>[2][number];
  const saved = entry(10, 20, "app", { workTypeId: "w" });
  const moved = bulkEdited(saved, { links: { taskId: "t" }, key: "other", branch: "b" }, [task], id);
  expect(moved).toMatchObject({ id: saved.id, status: "accepted", start: saved.start, end: saved.end, context: { key: "other", branch: "b" }, taskId: "t", projectId: "p", workTypeId: "w" });
  expect(bulkEdited(draft(10, 20), { links: { workTypeId: "w" } }, [], id)).toMatchObject({ id: "new", status: "accepted", workTypeId: "w", context: draft(10, 20).context });
});

it("lists the gaps of a day, less what was deleted or belongs to agents", () => {
  const min = (minutes: number) => minutes * 60_000;
  const day = { start: 0, end: min(1440) };
  const a = entry(10, 20);
  const b = entry(60, 70, "b");
  const range = (gaps: ReturnType<typeof gapsOf>) => gaps.map(({ start, end }) => [start / 60_000, end / 60_000]);
  expect(gapsOf([a, b], day)).toEqual([{ start: min(20), end: min(60), choices: [a, b] }]);
  expect(range(gapsOf([a, entry(30, 40, "x", { status: "deleted" }), b], day))).toEqual([[20, 30], [40, 60]]);
  expect(gapsOf([a, entry(15, 65, "x", { status: "deleted" }), b], day)).toEqual([]);
  expect(range(gapsOf([a, entry(25, 50, "x", agent), b], day))).toEqual([[20, 60]]);
  // A night after working past midnight is not a gap to look at.
  expect(gapsOf([entry(0, 68), entry(628, 700)], day)).toEqual([]);
  expect(range(gapsOf([entry(0, 60), entry(300, 360)], day))).toEqual([[60, 300]]);
  // Only days that hold the time on both sides have the gap between them.
  expect(gapsOf([a, b], { start: min(30), end: min(1440) })).toEqual([]);
  expect(gapsOf([a, entry(20.5, 30)], day)).toEqual([]);
});
