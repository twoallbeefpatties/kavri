import { expect, it } from "vitest";
import { contextForTask, openTasks, type TimerTask } from "../src/index.js";

const REPO = "github.com/o/app";
const task = (key: string, more: Partial<TimerTask> = {}): TimerTask => ({
  id: key, key, name: key, column: "todo", projectName: "Booking", repos: [], mine: false, ...more,
});

it("puts the likeliest task first and leaves out finished ones", () => {
  const tasks = [
    task("A-1"),
    task("A-2", { column: "done" }),
    task("A-3", { repos: [REPO] }),
    task("A-4", { mine: true }),
    task("A-5", { mine: true, repos: [REPO] }),
    task("A-6"),
  ];
  const keys = (here?: { key: string; branch?: string }) => openTasks(tasks, here).map(({ key }) => key);
  expect(keys({ key: REPO, branch: "feature/a-6-fix" })).toEqual(["A-6", "A-5", "A-4", "A-3", "A-1"]);
  expect(keys()).toEqual(["A-4", "A-5", "A-1", "A-3", "A-6"]);
});

it("labels a task's timer with the open repo only when the task belongs to it", () => {
  const here = { key: REPO, branch: "main" };
  expect(contextForTask(task("A-1", { repos: [REPO, "other"] }), here)).toEqual(here);
  expect(contextForTask(task("A-1"), { key: "x", branch: "a-1" })).toEqual({ key: "x", branch: "a-1" });
  expect(contextForTask(task("A-1", { repos: ["other"] }), here)).toEqual({ key: "other" });
  expect(contextForTask(task("A-1", { repos: ["other", "more"] }), here)).toEqual({ key: "Booking" });
  expect(contextForTask(task("A-1"), undefined)).toEqual({ key: "Booking" });
});
