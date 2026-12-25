import type { Timer } from "@kavri/core";
import { describe, expect, it } from "vitest";
import type { Device } from "../src/api.js";
import { hoursFrom, remindersOf } from "../src/reminders.js";

const HOUR = 3_600_000;
/** January 5, 2026 is a Monday. */
const on = (day: number) => new Date(2026, 0, day, 9).getTime();
const timer: Timer = { id: "t", actor: { type: "person" }, context: { key: "secret-client" }, start: on(9), timeZone: "UTC" };
const device: Device = { id: "d", name: "secret-laptop", createdAt: 0, lastSeenAt: on(6), lastRecordedAt: on(6), regular: true, agent: null };

describe("reminders", () => {
  it("come at 5 hours, and stay the same one after that", () => {
    expect(remindersOf(timer, [], on(9) + 5 * HOUR - 1)).toEqual([]);
    const [first] = remindersOf(timer, [], on(9) + 5 * HOUR);
    const [later] = remindersOf(timer, [], on(9) + 9 * HOUR);
    expect(later!.id).toBe(first!.id);
  });

  it("come when the person chose", () => {
    expect(remindersOf(timer, [], on(9) + 2 * HOUR, 2)).toHaveLength(1);
    expect(remindersOf(timer, [], on(9) + 7 * HOUR, 8)).toEqual([]);
    expect([hoursFrom("3"), hoursFrom(null), hoursFrom("0")]).toEqual([3, 5, 5]);
  });

  it("tell about a quiet device, and never what or which", () => {
    const all = remindersOf(timer, [device], on(9) + 6 * HOUR);
    expect(all.map(({ to }) => to)).toEqual(["timesheet", "devices"]);
    expect(all.map(({ title, body }) => title + body).join()).not.toContain("secret");
  });
});
