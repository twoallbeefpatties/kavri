import { expect, it } from "vitest";
import { groupLines } from "../src/today.js";

it("adds up the stretches of one repo or task, and keeps the latest first", () => {
  const task = { id: "t", key: "BOOK-12", name: "Reminders" };
  const groups = groupLines([
    { context: { key: "app", branch: "main" }, start: 500, length: 50 },
    { context: { key: "app" }, task, start: 400, length: 20 },
    { context: { key: "Call" }, start: 300, length: 30 },
    { context: { key: "app", branch: "other" }, start: 100, length: 10 },
  ]);
  expect(groups).toEqual([
    { label: "app", start: 500, end: 550, length: 60, count: 2 },
    { label: "app", task, start: 400, end: 420, length: 20, count: 1 },
    { label: "Call", start: 300, end: 330, length: 30, count: 1 },
  ]);
});
