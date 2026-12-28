import type { Item } from "@kavri/core";
import { describe, expect, it } from "vitest";
import { parseCsv, planImport, readCsv, readLength, spanOf, type CsvFile } from "../src/import.js";
import { csvOf, partsOf } from "../src/report.js";
import { NOTHING, type Catalog } from "../src/work.js";

const at = (day: number, hour: number, minute = 0, month = 2) => new Date(2026, month, day, hour, minute).getTime();
const catalog: Catalog = {
  ...NOTHING,
  clients: [{ id: "c", name: "Harbor Dental", contact: "", archived: false }],
  projects: [{ id: "p", clientId: "c", name: "Booking", prefix: "BOOK", repos: [], needsReview: false, membersOnly: false, memberIds: [], rates: [], archived: false }],
  tasks: [{ id: "t", key: "BOOK-1", projectId: "p", personId: null, name: "Reminders", column: "doing", issue: null, archived: false }],
  workTypes: [{ id: "w", name: "Design", billable: true, archived: false }],
};
const plan = (file: CsvFile, more: Partial<Parameters<typeof planImport>[1]> = {}) =>
  planImport(file, {
    order: file.order, who: file.people.length === 1 ? file.people[0]! : "", existing: [], catalog, known: [],
    personId: "me", now: at(1, 0, 0, 11), timeZone: "UTC", ...more,
  });
const existing = (start: number, end: number, more: object = {}) =>
  ({ id: "old", status: "accepted", corrected: false, actor: { type: "person" }, context: { key: "x" }, start, end, timeZone: "UTC", ...more }) as Item;
const read = (text: string) => readCsv(text)!;

describe("reading", () => {
  it("splits cells, whatever the separator", () => {
    expect(parseCsv('\ufeffA;B\r\n"x; ""y""\nz";2\r\n\r\n')).toEqual([["A", "B"], ['x; "y"\nz', "2"]]);
    expect(parseCsv("a\tb\n1\t")).toEqual([["a", "b"], ["1", ""]]);
  });

  it("reads lengths", () => {
    for (const text of ["1.5", "1,5", "1:30", "01:30:00", "1h 30m", "90m"]) expect(readLength(text)).toBe(90 * 60_000);
    for (const text of ["", "x", "-1", "1:3"]) expect(readLength(text)).toBeUndefined();
  });

  it("knows a file it cannot use", () => {
    expect(readCsv("")).toBeUndefined();
    expect(readCsv("Name,Phone\nAnn,1")).toBeUndefined();
    expect(readCsv("Date,Project\n2026-03-04,A")).toBeUndefined();
  });

  it("works out the order of a date from the others, or says it cannot", () => {
    expect(read("Date,Hours\n03/04/2026,1\n03/14/2026,1")).toMatchObject({ order: "mdy", unclear: false });
    expect(read("Date,Hours\n03/04/2026,1\n14/03/2026,1")).toMatchObject({ order: "dmy", unclear: false });
    const either = read("Date,Hours\n03/04/2026,1");
    expect(either.unclear).toBe(true);
    expect(plan(either, { order: "dmy" }).entries[0]!.start).toBe(at(3, 9, 0, 3));
    expect(plan(either, { order: "mdy" }).entries[0]!.start).toBe(at(4, 9));
  });
});

describe("other time trackers", () => {
  it("takes Toggl and Clockify times as they are, across midnight too", () => {
    const toggl = read(
      "User,Email,Client,Project,Task,Description,Billable,Start date,Start time,End date,End time,Duration,Tags\n" +
        "Me,me@x.com,Harbor Dental,booking,Reminders,Fix https://u:p@x.y/z the form,No,2026-03-04,22:30:00,2026-03-05,00:15:00,01:45:00,",
    );
    expect(plan(toggl).entries).toMatchObject([
      { start: at(4, 22, 30), end: at(5, 0, 15), context: { key: "Fix  the form" }, projectId: "p", taskId: "t", corrected: true },
    ]);
    const clockify = read(
      '"Project","Client","Description","User","Start Date","Start Time","End Date","End Time","Duration (h)","Duration (decimal)"\n' +
        '"New","","Call","Me","03/14/2026","12:05:00 AM","03/14/2026","01:00:00 PM","12:55:00","12.92"',
    );
    expect(plan(clockify)).toMatchObject({
      entries: [{ start: at(14, 0, 5), end: at(14, 13), context: { key: "Call" } }],
      missing: [{ client: "", project: "New" }],
    });
  });

  it("gives Harvest lines times, around what is there and what was recorded", () => {
    const harvest = read(
      "Date,Client,Project,Project Code,Task,Notes,Hours,First Name,Last Name\n" +
        ["2,A", "1,B", "20,C"].map((line) => line.split(",")).map(([hours, note]) => `2026-03-04,Harbor Dental,Booking,,Design,${note},${hours},Ann,Lee`).join("\n"),
    );
    const result = plan(harvest, { existing: [existing(at(4, 9, 30), at(4, 10)), existing(at(4, 12, 30), at(4, 13), { id: "d", status: "draft", source: "activity" })] });
    expect(result.entries.map(({ start, end, context }) => [context.key, start, end])).toEqual([
      ["A", at(4, 10), at(4, 12)],
      ["B", at(4, 13), at(4, 14)],
    ]);
    expect(result.entries[0]).toMatchObject({ projectId: "p", workTypeId: "w" });
    expect(result).toMatchObject({ placed: 2, covered: 0, skipped: { full: 1 } });
  });

  it("asks who you are when there are several people", () => {
    const file = read("Date,Hours,User\n2026-03-04,1,Ann\n2026-03-04,2,Bob");
    expect(file.people).toEqual(["Ann", "Bob"]);
    expect(plan(file, { who: "Bob" }).entries).toHaveLength(1);
  });
});

it("never adds a line twice, in this file or a longer one, and keeps equal lines apart", () => {
  const text = "Date,Hours,Notes\n2026-03-04,1,A\n2026-03-04,1,A";
  const first = plan(read(text)).entries;
  expect(new Set(first.map(({ id }) => id)).size).toBe(2);
  const again = plan(read(`${text}\n2026-03-05,1,B`), { existing: first });
  expect(again).toMatchObject({ skipped: { known: 2 }, entries: [{ context: { key: "B" } }] });
  expect(plan(read(text), { personId: "other" }).entries[0]!.id).not.toBe(first[0]!.id);
});

it("leaves out what overlaps, is unreadable, empty, or not yet over, and counts what it replaces", () => {
  const file = read(
    ["Date,Start,End", "2026-03-04,9:00,10:00", "2026-03-04,9:30,11:00", "2026-03-04,13:00,14:00", "2026-02-30,9:00,10:00", "2026-03-04,9:00,9:00", "2026-12-24,9:00,10:00"].join("\n"),
  );
  const result = plan(file, { existing: [existing(at(4, 13, 30), at(4, 15)), existing(at(4, 9, 45), at(4, 12), { id: "d", status: "draft", source: "activity" })] });
  expect(result.entries).toHaveLength(1);
  expect(result.skipped).toEqual({ overlap: 2, unread: 1, empty: 1, future: 1 });
  expect(result.covered).toBe(15 * 60_000);
});

it("reads Kavri's own file back, without agents or time to accept", () => {
  const items = [
    existing(at(4, 9), at(4, 10), { context: { key: "github.com/z/app", branch: "-odd" }, projectId: "p", taskId: "t" }),
    existing(at(4, 11), at(4, 12), { id: "2", status: "draft" }),
    existing(at(4, 9), at(4, 10), { id: "3", actor: { type: "agent", id: "bot" } }),
  ];
  const file = read(csvOf(partsOf(items, { start: at(1, 0), end: at(30, 0) }), catalog));
  const result = plan(file, { known: ["github.com/z/app"] });
  expect(result.entries).toMatchObject([{ start: at(4, 9), end: at(4, 10), context: { key: "github.com/z/app", branch: "-odd" }, projectId: "p", taskId: "t" }]);
  expect(result.skipped).toEqual({ waiting: 1 });
});

it("reads back a day that is full from midnight to midnight", () => {
  const long = existing(at(4, 20), at(7, 5));
  const file = read(csvOf(partsOf([long], { start: at(1, 0), end: at(30, 0) }), catalog));
  const result = plan(file);
  expect(result.skipped).toEqual({});
  expect(result.entries.map(({ start, end }) => [start, end])).toEqual([[at(4, 20), at(5, 0)], [at(5, 0), at(6, 0)], [at(6, 0), at(7, 0)], [at(7, 0), at(7, 5)]]);
});

it("knows which days to look at", () => {
  expect(spanOf(read("Date,Hours\n2026-03-04,1\n2026-03-09,1"), "mdy")).toEqual({ start: at(4, 0), end: at(10, 0) });
});

describe("what a file could be mistaken for", () => {
  const own = "Date,Start,End,Hours,Repo or label,Branch,Client,Project,Task,Work type,Status,Who\n";

  it("never takes an agent's time as the person's", () => {
    const file = read(`${own}2026-03-04,09:00,10:00,1.00,app,,,,,,Accepted,claude`);
    expect(file.people).toEqual(["Me"]);
    expect(plan(file).entries).toEqual([]);
  });

  it("does not use another client's project of the same name", () => {
    const line = (client: string) => read(`Date,Client,Project,Hours\n2026-03-04,${client},Booking,1`);
    expect(plan(line("Other"))).toMatchObject({ entries: [{ context: { key: "Booking" } }], missing: [{ client: "Other", project: "Booking" }] });
    expect(plan(line("Other")).entries[0]).not.toHaveProperty("projectId");
    expect(plan(line("")).entries[0]).toMatchObject({ projectId: "p" });
  });

  it("believes the length when the end looks earlier, as in the hour that clocks repeat", () => {
    const [entry] = plan(read(`${own}2026-11-01,01:30,01:15,0.75,app,,,,,,Accepted,Me`), { now: at(1, 0, 0, 12) }).entries;
    expect(entry!.end - entry!.start).toBe(45 * 60_000);
  });
});
