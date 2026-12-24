import type { Item } from "@kavri/core";
import { describe, expect, it } from "vitest";
import { decide, mergedEntry, planMerge, planSave } from "../src/day.js";
import { csvOf, linkRowsOf, partsOf } from "../src/report.js";
import {
  addDays,
  daysAway,
  freeHours,
  labelFor,
  mondayText,
  NOTHING,
  rateAt,
  readyForReview,
  relink,
  reviewOver,
  timeBy,
  weekRange,
  weekRows,
  withTask,
  workingDays,
  type Catalog,
  type ProjectReview,
  type TimeOff,
} from "../src/work.js";

const HOUR = 3_600_000;
const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
const item = (id: string, start: number, end: number, more: object = {}) =>
  ({
    id,
    status: "accepted",
    corrected: false,
    actor: { type: "person" },
    context: { key: "app" },
    start,
    end,
    timeZone: "UTC",
    ...more,
  }) as Item;
const project = (id: string, needsReview: boolean, clientId: string | null = null) => ({
  id,
  clientId,
  name: id.toUpperCase(),
  prefix: id.toUpperCase(),
  repos: [],
  needsReview,
  membersOnly: false,
  memberIds: [],
  rates: [],
  archived: false,
});
const catalog: Catalog = {
  ...NOTHING,
  clients: [{ id: "acme", name: "Acme", contact: "", archived: false }],
  projects: [project("work", true, "acme"), project("own", false)],
  tasks: [{ id: "t", key: "WORK-1", projectId: "work", personId: null, name: "Fix", column: "todo", issue: null, archived: false }],
};
const review = (more: Partial<ProjectReview> = {}): ProjectReview => ({
  personId: "me",
  projectId: "work",
  week: "2026-12-21",
  ...weekRange("2026-12-21"),
  status: "submitted",
  note: "",
  submittedAt: 1,
  decidedAt: null,
  decidedBy: null,
  total: 0,
  ...more,
});
const newId = () => "new";

describe("links", () => {
  it("are kept when a draft is accepted, and dropped when it is deleted", () => {
    const draft = item("d", at(21, 9), at(21, 10), { status: "draft", source: "activity", projectId: "work", taskId: "t" });
    expect(decide(draft, { status: "accepted" }, newId)).toMatchObject({ projectId: "work", taskId: "t", corrected: false });
    expect(decide(draft, { status: "deleted" }, newId)).not.toHaveProperty("taskId");
  });

  it("can be changed without calling the time wrong", () => {
    const draft = item("d", at(21, 9), at(21, 10), { status: "draft", source: "activity", projectId: "work", taskId: "t" });
    const plan = planSave(draft, { context: draft.context, links: { projectId: "own" }, start: draft.start, end: draft.end }, [draft], {
      now: at(22, 0),
      timeZone: "UTC",
      newId,
    });
    expect("change" in plan && plan.change.saved).toMatchObject({ projectId: "own", corrected: false });
    expect("change" in plan && plan.change.saved).not.toHaveProperty("taskId");
  });

  it("follow the longest part with the chosen label in a merge", () => {
    const items = [
      item("a", at(21, 9), at(21, 10), { projectId: "own" }),
      item("b", at(21, 10), at(21, 13), { projectId: "work", taskId: "t" }),
      item("c", at(21, 13), at(21, 18), { context: { key: "other" } }),
    ];
    const { entry } = mergedEntry(planMerge(items, items)!, { key: "app" }, newId);
    expect(entry).toMatchObject({ projectId: "work", taskId: "t" });
  });

  it("keep the project and task in step", () => {
    const entry = item("a", 0, 1, { projectId: "own", workTypeId: "w" }) as never;
    const linked = withTask(entry, catalog.tasks[0]);
    expect(linked).toMatchObject({ projectId: "work", taskId: "t", workTypeId: "w" });
    expect(withTask(linked, undefined)).toEqual({ ...linked, taskId: undefined });
  });

  it("label a timer with the project's repo only when there is no doubt", () => {
    const one = { ...catalog.projects[0]!, repos: ["github.com/a/b"] };
    expect(labelFor(one)).toBe("github.com/a/b");
    expect(labelFor({ ...one, repos: ["a", "b"] })).toBe("WORK");
  });
});

it("reports by client, project, and task add up to the same total", () => {
  const items = [
    item("a", at(21, 9), at(21, 11), { projectId: "work", taskId: "t" }),
    item("b", at(21, 12), at(21, 13), { projectId: "own" }),
    item("c", at(21, 14), at(21, 18), { status: "draft", source: "activity" }),
  ];
  const parts = partsOf(items, weekRange("2026-12-21"));
  const rows = (by: "client" | "project" | "task" | "work") =>
    linkRowsOf(parts, by, catalog).map(({ key, total, to }) => [key, total / HOUR, to]);
  expect(rows("client")).toEqual([["No client", 5, undefined], ["Acme", 2, "clients/acme"]]);
  expect(rows("project")).toEqual([["No project", 4, undefined], ["WORK", 2, "projects/work"], ["OWN", 1, "projects/own"]]);
  expect(rows("task")).toEqual([["No task", 5, undefined], ["WORK-1 Fix", 2, "tasks/WORK-1"]]);
  expect(rows("work")).toEqual([["No work type", 7, undefined]]);
  expect(csvOf(parts, catalog).split("\r\n")[1]).toBe("2026-12-21,09:00,11:00,2.00,app,,Acme,WORK,WORK-1,,Accepted,Me");
});

describe("review", () => {
  const week = weekRange("2026-12-21");
  const items = [
    item("a", at(21, 9), at(21, 11), { projectId: "work" }),
    item("b", at(21, 12), at(21, 13), { projectId: "own" }),
    item("c", at(21, 14), at(21, 18)),
    item("d", at(22, 9), at(22, 10), { status: "draft", source: "activity", projectId: "work" }),
    item("e", at(21, 9), at(21, 11), { projectId: "work", actor: { type: "agent", id: "x" } }),
    item("f", at(20, 9), at(20, 11), { projectId: "work" }),
  ];

  it("takes only a person's time on projects that ask for it", () => {
    expect(readyForReview(items, week, catalog.projects, [])).toEqual({ projectIds: ["work"], time: 2 * HOUR, open: 1 });
    expect(readyForReview(items, week, [project("work", false)], [])).toEqual({ projectIds: [], time: 0, open: 0 });
    expect(readyForReview(items, week, catalog.projects, [review()]).projectIds).toEqual([]);
    expect(readyForReview(items, week, catalog.projects, [review({ status: "returned" })]).projectIds).toEqual(["work"]);
  });

  it("holds only time on that project in that week", () => {
    const held = (reviews: ProjectReview[]) => items.filter((one) => reviewOver(one, reviews)).map(({ id }) => id);
    expect(held([review()])).toEqual(["a", "d"]);
    expect(held([review({ status: "reviewed" })])).toEqual(["a", "d"]);
    expect(held([review({ status: "returned" })])).toEqual([]);
  });

  it("keep each day whole in a week when the clocks go forward", () => {
    const HOUR = 3_600_000;
    const late = { id: "a", personId: "me", key: "app", start: 4 * 24 * HOUR + 23.9 * HOUR, end: 5 * 24 * HOUR };
    expect(weekRows([late], { start: 0, end: 167 * HOUR })[0]!.days.findIndex(Boolean)).toBe(4);
  });

  it("shows every minute on the day it starts", () => {
    const entry = (id: string, start: number, end: number, taskId?: string) => ({
      id,
      personId: "me",
      key: "app",
      projectId: "work",
      ...(taskId && { taskId }),
      start,
      end,
    });
    const rows = weekRows([entry("a", at(21, 9), at(21, 10), "t"), entry("b", at(27, 23), at(28, 1)), entry("c", at(28, 9), at(28, 10))], week);
    expect(rows.map((row) => [row.taskId, row.days.map((time) => time / HOUR), row.total / HOUR])).toEqual([
      [undefined, [0, 0, 0, 0, 0, 0, 2], 2],
      ["t", [1, 0, 0, 0, 0, 0, 0], 1],
    ]);
  });
});

describe("days and hours", () => {
  it("find the Monday, across months and years", () => {
    expect(mondayText(new Date(2027, 0, 3, 23))).toBe("2026-12-28");
    expect(mondayText(new Date(2026, 11, 21))).toBe("2026-12-21");
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(weekRange("2026-12-21")).toEqual({ start: at(21, 0), end: at(28, 0) });
  });

  const off = (firstDay: string, lastDay: string, status: TimeOff["status"] = "approved"): TimeOff => ({
    id: firstDay,
    personId: "me",
    kind: "Vacation",
    firstDay,
    lastDay,
    status,
    decidedBy: null,
  });
  it("count approved working days in the week they fall", () => {
    const list = [off("2026-12-24", "2026-12-29"), off("2026-12-30", "2026-12-30", "waiting")];
    expect(workingDays(list[0]!)).toBe(4);
    expect(daysAway(list, "me", "2026-12-21", "2026-12-27")).toBe(2);
    expect(daysAway(list, "me", "2026-12-28", "2027-01-03")).toBe(2);
    expect(daysAway(list, "sam", "2026-12-21", "2026-12-27")).toBe(0);
  });

  it("leave fewer free hours for each day off", () => {
    expect([freeHours(40, 0, 30), freeHours(40, 2, 30), freeHours(32, 5, 0), freeHours(40, 0, 12.5)]).toEqual([10, -6, 0, 27.5]);
  });

  it("clip time to the range", () => {
    const entries = [{ id: "a", personId: "me", key: "app", start: at(20, 23), end: at(21, 2) }];
    expect(timeBy(entries, weekRange("2026-12-21"), (entry) => entry.personId)).toEqual([{ key: "me", time: 2 * HOUR }]);
  });
});

it("uses the rate that counted at the time", () => {
  const rates = [{ since: 0, cents: 5000 }, { since: at(20, 0), cents: 8000 }];
  expect(rateAt({ rates }, at(19, 23))).toBe(5000);
  expect(rateAt({ rates }, at(20, 0))).toBe(8000);
  expect(rateAt({ rates: rates.slice(1) }, at(19, 0))).toBe(0);
  expect(rateAt(undefined, at(20, 0))).toBe(0);
});

it("changes only the links it was asked to, and keeps task and project agreeing", () => {
  const { tasks } = catalog;
  const links = { projectId: "work", taskId: "t", workTypeId: "w" };
  expect(relink(links, { workTypeId: "" }, tasks)).toEqual({ projectId: "work", taskId: "t" });
  expect(relink(links, { projectId: "own" }, tasks)).toEqual({ projectId: "own", workTypeId: "w" });
  expect(relink(links, { projectId: "work" }, tasks)).toEqual(links);
  expect(relink(links, { projectId: "" }, tasks)).toEqual({ workTypeId: "w" });
  expect(relink(links, { taskId: "" }, tasks)).toEqual({ projectId: "work", workTypeId: "w" });
  expect(relink({ projectId: "own" }, { taskId: "t" }, tasks)).toEqual({ projectId: "work", taskId: "t" });
});
