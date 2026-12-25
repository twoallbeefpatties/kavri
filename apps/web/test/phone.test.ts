import type { Item, Timer } from "@kavri/core";
import { describe, expect, it } from "vitest";
import { switchesOf } from "../src/phone.js";
import { NOTHING, type Task } from "../src/work.js";

const actor = { type: "person" as const };
const item = (key: string, end: number) => ({ id: `${key}${end}`, status: "draft", start: end - 1, end, actor, context: { key, branch: "main" }, timeZone: "UTC" }) as unknown as Item;
const task = (id: string, more: Partial<Task> = {}): Task => ({ id, key: `T-${id}`, name: "x", projectId: "p", personId: "me", column: "todo", issue: null, archived: false, ...more });
const catalog = { ...NOTHING, tasks: [task("1"), task("2", { column: "doing" }), task("3", { personId: "sam" }), task("4", { column: "done" })] };
const running = (key: string, taskId?: string): Timer => ({ id: "t", actor, context: { key }, start: 0, timeZone: "UTC", ...(taskId && { taskId }) });
const ids = (timer?: Timer) => switchesOf({ items: [item("a", 1), item("b", 5), item("a", 3), item("c", 2)], running: timer, catalog, me: "me" }).map(({ id }) => id);

describe("what a phone offers to start", () => {
  it("is the latest work once each, then the person's own open tasks", () => {
    expect(ids()).toEqual(["b", "a", "c", "2", "1"]);
  });

  it("leaves out what is running, but not the label of a running task", () => {
    expect(ids(running("b"))).toEqual(["a", "c", "2", "1"]);
    expect(ids(running("b", "2"))).toEqual(["b", "a", "c", "1"]);
  });

  it("never carries a branch over", () => {
    const [first] = switchesOf({ items: [item("a", 1)], running: undefined, catalog: NOTHING, me: "me" });
    expect(first!.context).toEqual({ key: "a" });
  });
});
