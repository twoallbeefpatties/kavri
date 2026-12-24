import { dayRange, type Item } from "@tymora/core";
import { describe, expect, it } from "vitest";
import {
  chunksOf,
  csvOf,
  daysOf,
  joinReviews,
  partsOf,
  periodOf,
  rowsOf,
  sumOf,
  summaryOf,
  type PeriodKind,
} from "../src/report.js";
import { NOTHING } from "../src/work.js";

const HOUR = 3_600_000;
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const item = (start: number, end: number, key = "github.com/zach/tymora", extra: object = {}): Item =>
  ({
    id: `${key}${start}`,
    status: "accepted",
    corrected: false,
    actor: { type: "person" },
    context: { key },
    start,
    end,
    timeZone: "UTC",
    ...extra,
  }) as Item;

describe("periods", () => {
  it("join up in both directions", () => {
    for (const kind of ["week", "month", "quarter", "year"] satisfies PeriodKind[])
      for (let month = 0; month < 12; month++) {
        const date = new Date(2026, month, 31, 12);
        const period = periodOf(kind, date);
        expect(period.start).toBeLessThanOrEqual(date.getTime());
        expect(period.end).toBeGreaterThan(date.getTime());
        expect(periodOf(kind, date, 1).start).toBe(period.end);
        expect(periodOf(kind, date, -1).end).toBe(period.start);
      }
  });

  it("split into ranges the server accepts, with nothing left out", () => {
    const year = periodOf("year", new Date(2028, 5, 1));
    const chunks = chunksOf(year);
    expect(chunks[0]!.start).toBe(year.start);
    expect(chunks.at(-1)!.end).toBe(year.end);
    chunks.slice(1).forEach((chunk, index) => expect(chunk.start).toBe(chunks[index]!.end));
    for (const { start, end } of chunks) expect(end - start).toBeLessThanOrEqual(93 * 24 * HOUR);
  });
});

it("counts time that crosses an edge once", () => {
  const entry = item(at(1, 9), at(1, 10)) as never;
  const review = { drafts: [], entries: [entry], running: [], notes: [], commits: [], rejected: 1 };
  expect(joinReviews([review, review])).toEqual({ ...review, rejected: 2 });
});

describe("report rows", () => {
  const day = dayRange(new Date(2026, 11, 22));
  const items = [
    item(at(21, 23), at(22, 1)),
    item(at(22, 9), at(22, 12), "Client call", { status: "draft", source: "timer" }),
    item(at(22, 13), at(22, 14), undefined, { context: { key: "github.com/zach/tymora", branch: "main" } }),
    item(at(22, 15), at(22, 16), undefined, { status: "deleted" }),
  ];

  it("count only time inside the range, and never deleted time", () => {
    expect(sumOf(partsOf(items, day))).toEqual({ accepted: 2 * HOUR, toReview: 3 * HOUR, total: 5 * HOUR });
  });

  it("group by repo, by branch, and by day, with the same total", () => {
    const parts = partsOf(items, { start: at(21, 0), end: at(23, 0) });
    expect(rowsOf(parts, "key").map(({ key, total }) => [key, total / HOUR])).toEqual([
      ["Client call", 3],
      ["github.com/zach/tymora", 3],
    ]);
    expect(rowsOf(parts, "branch").map(({ branch, total }) => [branch, total / HOUR])).toEqual([
      [undefined, 3],
      [undefined, 2],
      ["main", 1],
    ]);
    expect(daysOf(parts).map((group) => sumOf(group.parts).total / HOUR)).toEqual([1, 5]);
  });
});

it("exports time for a spreadsheet, without formulas", () => {
  const context = { key: 'Call, "Ann"', branch: "=HYPERLINK(1)" };
  const parts = partsOf([item(at(21, 23, 30), at(22, 0, 15), undefined, { context })], {
    start: at(21, 0),
    end: at(23, 0),
  });
  expect(csvOf(parts, NOTHING).split("\r\n")).toEqual([
    "Date,Start,End,Hours,Repo or label,Branch,Client,Project,Task,Work type,Status,Who",
    `2026-12-21,23:30,00:00,0.50,"Call, ""Ann""",'=HYPERLINK(1),,,,,Accepted,Me`,
    `2026-12-22,00:00,00:15,0.25,"Call, ""Ann""",'=HYPERLINK(1),,,,,Accepted,Me`,
  ]);
});

it("writes a summary by project, with commits where their work is", () => {
  const catalog = {
    ...NOTHING,
    clients: [{ id: "c", name: "Harbor Dental", contact: "", archived: false }],
    projects: [{ id: "p", clientId: "c", name: "Booking", prefix: "BOOK", repos: ["github.com/h/booking"], needsReview: false, archived: false }],
    tasks: [{ id: "t", key: "BOOK-1", projectId: "p", personId: null, name: "Reminders", column: "doing" as const, archived: false }],
  };
  const range = periodOf("week", new Date(2026, 11, 21));
  const parts = partsOf(
    [
      item(at(21, 9), at(21, 12), "github.com/h/booking", { projectId: "p", taskId: "t" }),
      item(at(22, 9), at(22, 10), "github.com/h/booking", { projectId: "p" }),
      item(at(22, 11), at(22, 11, 30), "Client call", { status: "draft" }),
    ],
    range,
  );
  const commit = (id: string, when: number, key: string) => ({ id, at: when, context: { key }, subject: `Did ${id}` });
  const text = summaryOf(parts, range, catalog, {
    notes: [{ id: "n", at: at(22, 10), actor: { type: "person" }, text: "Ask\nAnn" }],
    commits: [
      ...Array.from({ length: 11 }, (_, index) => commit(`a${index}`, at(21, 10), "github.com/h/booking")),
      commit("z", at(23, 9), "github.com/h/other"),
    ],
  });
  const lines = text.split("\n");
  expect(lines.slice(1, 6)).toEqual([
    "4h 30m on 2 days. 30m of it is still to accept.",
    "",
    "Booking (Harbor Dental): 4h 00m",
    "- BOOK-1 Reminders: 3h 00m",
    "- Other work: 1h 00m",
  ]);
  expect(lines.filter((line) => line.startsWith("- Commit: Did a"))).toHaveLength(10);
  expect(text).toContain("- And 1 more commits".replace("commits", "commit"));
  expect(text).toContain("\n\nClient call: 30m\n\nh/other: commits only\n- Commit: Did z\n\nNotes\n- ");
  expect(lines.at(-1)).toMatch(/: Ask Ann$/);
});
