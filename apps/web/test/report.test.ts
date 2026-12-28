import { dayRange, type Item } from "@kavri/core";
import { describe, expect, it } from "vitest";
import {
  chunksOf,
  csvOf,
  daysOf,
  filterParts,
  headlineOf,
  joinReviews,
  linkRowsOf,
  listedIn,
  listedOf,
  sharedBy,
  stretchesOf,
  NO_FILTER,
  NO_LINK,
  partsOf,
  periodOf,
  rowsOf,
  sumOf,
  summaryOf,
  type PeriodKind,
} from "../src/report.js";
import { readCsv, spanOf } from "../src/import.js";
import { NOTHING, type Catalog } from "../src/work.js";

const HOUR = 3_600_000;
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const item = (start: number, end: number, key = "github.com/zach/kavri", extra: object = {}): Item =>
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
        const period = periodOf(kind, date, 1);
        expect(period.start).toBeLessThanOrEqual(date.getTime());
        expect(period.end).toBeGreaterThan(date.getTime());
        expect(periodOf(kind, date, 1, 1).start).toBe(period.end);
        expect(periodOf(kind, date, 1, -1).end).toBe(period.start);
      }
  });

  it("split into ranges the server accepts, with nothing left out", () => {
    const year = periodOf("year", new Date(2028, 5, 1), 1);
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
    item(at(22, 13), at(22, 14), undefined, { context: { key: "github.com/zach/kavri", branch: "main" } }),
    item(at(22, 15), at(22, 16), undefined, { status: "deleted" }),
  ];

  it("count only time inside the range, and never deleted time", () => {
    expect(sumOf(partsOf(items, day))).toEqual({ accepted: 2 * HOUR, toReview: 3 * HOUR, total: 5 * HOUR, amount: 0 });
  });

  it("group by repo, by branch, and by day, with the same total", () => {
    const parts = partsOf(items, { start: at(21, 0), end: at(23, 0) });
    expect(rowsOf(parts, "key").map(({ key, total }) => [key, total / HOUR])).toEqual([
      ["Client call", 3],
      ["github.com/zach/kavri", 3],
    ]);
    expect(rowsOf(parts, "branch").map(({ branch, total }) => [branch, total / HOUR])).toEqual([
      [undefined, 3],
      [undefined, 2],
      ["main", 1],
    ]);
    expect(daysOf(parts).map((group) => sumOf(group.parts).total / HOUR)).toEqual([1, 5]);
  });
});

describe("the entries behind a number", () => {
  const week = { start: at(21, 0), end: at(28, 0) };
  const time = (list: { start: number; end: number }[]) => list.reduce((sum, { start, end }) => sum + end - start, 0);

  it("add up to each row, and to nothing else", () => {
    const branch = (name: string) => ({ context: { key: "app", branch: name } });
    const parts = partsOf(
      [
        item(at(21, 23), at(22, 1), "app", branch("main")),
        item(at(22, 9), at(22, 9, 2), "app"),
        item(at(22, 10), at(22, 11), "app", { status: "draft", source: "activity", toAccept: true, projectId: "p" }),
        item(at(22, 12), at(22, 13), "app", { actor: { type: "agent", id: "claude" } }),
        item(at(22, 14), at(22, 15), "app", { status: "deleted" }),
      ],
      week,
    );
    for (const row of [...rowsOf(parts, "key"), ...rowsOf(parts, "branch"), ...linkRowsOf(parts, "project", NOTHING)]) {
      expect(time(listedOf(row.parts))).toBe(row.total);
    }
    expect(listedOf(rowsOf(parts, "branch")[0]!.parts)).toEqual([
      { id: `app${at(22, 9)}`, day: at(22, 0), key: "app", start: at(22, 9), end: at(22, 9, 2), saved: true },
      { id: `app${at(22, 10)}`, day: at(22, 0), key: "app", projectId: "p", toAccept: true, start: at(22, 10), end: at(22, 11) },
      { id: `app${at(22, 12)}`, day: at(22, 0), key: "app", agent: "claude", start: at(22, 12), end: at(22, 13), saved: true },
    ]);
  });

  it("are cut at midnight and at the edges, in order", () => {
    const entry = (id: string, start: number, end: number) => ({ id, personId: "me", key: "app", start, end });
    const listed = listedIn([entry("late", at(27, 23), at(28, 2)), entry("night", at(21, 23), at(22, 1)), entry("before", at(20, 9), at(20, 10))], week);
    expect(listed.map(({ id, day, start, end }) => [id, day, start, end])).toEqual([
      ["night", at(21, 0), at(21, 23), at(22, 0)],
      ["night", at(22, 0), at(22, 0), at(22, 1)],
      ["late", at(27, 0), at(27, 23), at(28, 0)],
    ]);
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
    projects: [{ id: "p", clientId: "c", name: "Booking", prefix: "BOOK", repos: ["github.com/h/booking"], needsReview: false, membersOnly: false, memberIds: [], rates: [], archived: false }],
    tasks: [{ id: "t", key: "BOOK-1", projectId: "p", personId: null, name: "Reminders", column: "doing" as const, issue: null, archived: false }],
  };
  const range = periodOf("week", new Date(2026, 11, 21), 1);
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

describe("with rates and links", () => {
  const catalog: Catalog = {
    ...NOTHING,
    currency: "EUR",
    clients: [{ id: "c", name: "Harbor Dental", contact: "", archived: false }],
    projects: [
      {
        id: "p", clientId: "c", name: "Booking", prefix: "BOOK", repos: [], needsReview: true, archived: false,
        membersOnly: false, memberIds: [], rates: [{ since: 0, cents: 6000 }, { since: at(22, 0), cents: 9000 }],
      },
    ],
    tasks: [{ id: "t", key: "BOOK-1", projectId: "p", personId: null, name: "Reminders", column: "doing", issue: null, archived: false }],
    workTypes: [
      { id: "w", name: "Design", billable: true, archived: false },
      { id: "x", name: "Travel", billable: false, archived: false },
    ],
  };
  const range = periodOf("week", new Date(2026, 11, 21), 1);
  const parts = partsOf(
    [
      // Crosses midnight into the day the new rate starts.
      item(at(21, 23), at(22, 1), "app", { projectId: "p", taskId: "t", workTypeId: "w" }),
      item(at(22, 9), at(22, 10), "travel", { projectId: "p", workTypeId: "x" }),
      item(at(22, 11), at(22, 12), "waiting", { status: "draft", projectId: "p", needsReview: true }),
      item(at(22, 11), at(22, 12), "robot", { projectId: "p", actor: { type: "agent", id: "claude" } }),
      item(at(23, 9), at(23, 10), "loose"),
    ],
    range,
  );

  it("says what accepted, billable time of a person is worth", () => {
    expect(sumOf(parts, catalog).amount).toBe(15_000);
    expect(linkRowsOf(parts, "project", catalog).map(({ key, amount }) => [key, amount])).toEqual([["Booking", 15_000], ["No project", 0]]);
    expect(sumOf(parts).amount).toBe(0);
  });

  it("sums up a range in one line", () => {
    const { total, days, most } = headlineOf(parts, catalog);
    expect([total / 3_600_000, days]).toEqual([6, 3]);
    expect(most.map(({ name, time }) => [name, time / 3_600_000])).toEqual([["Booking", 5], ["loose", 1]]);
  });

  it("finds entries by words, project, and work type", () => {
    const keys = (filter: object) => [...new Set(filterParts(parts, { ...NO_FILTER, ...filter }, catalog).map((part) => part.item.context.key))];
    expect(keys({})).toHaveLength(5);
    expect(keys({ text: " harbor  REMIND" })).toEqual(["app"]);
    expect(keys({ text: "harbor loose" })).toEqual([]);
    expect(keys({ projectId: NO_LINK })).toEqual(["loose"]);
    expect(keys({ projectId: "p", workTypeId: "x" })).toEqual(["travel"]);
  });

  it("exports amounts only when there are rates, in a file that can still be imported", () => {
    const text = csvOf(parts, catalog);
    const lines = text.split("\r\n");
    expect(lines[0]).toMatch(/,Who,Hourly rate,Amount,Currency$/);
    expect(lines[1]).toMatch(/,60\.00,60\.00,EUR$/);
    expect(lines[2]).toMatch(/,90\.00,90\.00,EUR$/);
    expect(spanOf(readCsv(text)!, "mdy")).toBeDefined();
    expect(csvOf(partsOf([item(at(23, 9), at(23, 10))], range), catalog)).not.toContain("Amount");
  });
});

describe("the entries behind a number", () => {
  const MIN = 60_000;
  const one = (id: string, start: number, end: number, more: object = {}) => ({ id, day: 0, key: "app", branch: "main", start: start * MIN, end: end * MIN, ...more });

  it("say once what they share, and a lone one says it all itself", () => {
    expect(sharedBy([one("a", 0, 5)])).toEqual([]);
    expect(sharedBy([one("a", 0, 5), one("b", 9, 12, { branch: "fix", toAccept: true })])).toEqual(["personId", "key", "agent", "projectId", "taskId", "workTypeId"]);
  });

  it("read as one stretch when they touch and say the same, and still add up", () => {
    const list = [one("a", 0, 5), { ...one("b", 5, 9), start: 5 * MIN + 1 }, one("c", 9, 12, { branch: "fix" }), one("d", 14, 20, { branch: "fix" }), one("e", 20, 25, { branch: "fix", day: 1 })];
    const stretches = stretchesOf(list);
    expect(stretches.map(({ entries }) => entries.map(({ id }) => id).join(""))).toEqual(["ab", "c", "d", "e"]);
    expect(stretches[0]).toMatchObject({ start: 0, end: 9 * MIN, time: 9 * MIN - 1 });
    expect(stretches.reduce((sum, { time }) => sum + time, 0)).toBe(list.reduce((sum, { start, end }) => sum + end - start, 0));
    expect(stretchesOf(list, false)).toHaveLength(5);
  });

  it("never join the time of two people, or of a person and an agent", () => {
    expect(stretchesOf([one("a", 0, 5, { personId: "me" }), one("b", 5, 9, { personId: "sam" }), one("c", 9, 12, { personId: "sam", agent: "claude" })])).toHaveLength(3);
  });
});
