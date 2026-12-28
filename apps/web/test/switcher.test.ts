import type { Item, Timer } from "@kavri/core";
import { describe, expect, it } from "vitest";
import { choicesOf, iconOf, search, type Around } from "../src/switcher.js";
import { NOTHING, type Task } from "../src/work.js";

const task = (id: string, name: string, more: Partial<Task> = {}): Task => ({ id, key: `BOOK-${id}`, name, projectId: "p", personId: null, column: "todo", issue: null, archived: false, ...more });
const project = { id: "p", clientId: null, name: "Booking", prefix: "BOOK", repos: ["github.com/me/book"], needsReview: false, membersOnly: false, memberIds: [], rates: [], archived: false };
const known = ["github.com/me/app", "Client call"];
const around: Around = {
  catalog: { ...NOTHING, projects: [project, { ...project, id: "old", name: "Old one", archived: true }], tasks: [task("1", "Reminder emails"), task("2", "Shipped", { column: "done" })] },
  permissions: [], known, running: undefined, items: [], me: "me", sections: [["import", "Import"]],
};
const actor = { type: "person" as const };
const timer = (key: string): Timer => ({ id: "t", actor, context: { key }, start: 0, timeZone: "UTC" });
const item = (key: string, end: number) => ({ id: key, status: "draft", start: end - 1, end, actor, context: { key }, timeZone: "UTC" }) as unknown as Item;
const names = (typed: string, more: Partial<Around> = {}) => search(choicesOf({ ...around, ...more }), typed, known).map(({ name, kind }) => `${kind}: ${name}`);

describe("the quick switcher", () => {
  it("offers only what the person may open and what is not over", () => {
    expect(names("team")).toEqual(["Start timer: team"]);
    expect(names("team", { permissions: ["people.manage"] })[0]).toBe("Page: Team");
    expect(names("shipped")).toEqual(["Start timer: shipped"]);
    expect(names("old one")).toEqual(["Start timer: old one"]);
  });

  it("puts names that start with the text first, and a new label last", () => {
    expect(names("re")).toEqual(["Page: Review", "Page: Reports", "Start timer: BOOK-1 Reminder emails", "Task: BOOK-1 Reminder emails", "Page: Forecast", "Start timer: re"]);
    expect(names("start rem")[0]).toBe("Start timer: BOOK-1 Reminder emails");
  });

  it("starts a task's timer under its project's repo, and a known name only once", () => {
    const [found] = search(choicesOf(around), "start book-1", known);
    expect(found!.act).toEqual({ start: { key: "github.com/me/book" }, taskId: "1" });
    expect(names("client call")).toEqual(["Start timer: Client call"]);
    expect(names("https://example.com/x?token=1").join()).not.toContain("token");
  });

  it("offers the latest work before the pages until something is typed, and each once", () => {
    const more = { running: timer("Client call"), items: [item("github.com/me/app", 5), item("Client call", 9), item("Other", 7)] };
    const all = names("", more);
    expect(all.slice(0, 5)).toEqual(["Client call: Stop timer", "Action: Add time", "Start timer: Other", "Start timer: me/app", "Page: Timesheet"]);
    expect(new Set(all).size).toBe(all.length);
  });

  it("stops a timer only while one runs", () => {
    expect(names("stop")).toEqual(["Start timer: stop"]);
    expect(names("", { running: timer("Client call") })[0]).toBe("Client call: Stop timer");
  });

  it("gives each choice the icon of what it opens or does", () => {
    const icon = (typed: string, more: Partial<Around> = {}) => iconOf(search(choicesOf({ ...around, ...more }), typed, known)[0]!);
    expect([icon("reports"), icon("add time"), icon("start rem"), icon("project booking"), icon("import")]).toEqual(["reports", "add", "play", "projects", "settings"]);
    expect(icon("", { running: timer("Client call") })).toBe("stop");
  });
});
