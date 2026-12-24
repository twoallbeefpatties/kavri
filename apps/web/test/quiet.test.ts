import { describe, expect, it } from "vitest";
import type { Device } from "../src/api.js";
import { missedWeekdays, quietDevices } from "../src/quiet.js";

/** January 5, 2026 is a Monday. */
const on = (day: number, hour = 9) => new Date(2026, 0, day, hour).getTime();
const device = (seen: number | null, recorded: number | null = seen, regular = true): Device => ({
  id: "d", name: "laptop", createdAt: 0, lastSeenAt: seen, lastRecordedAt: recorded, regular, agent: null,
});

describe("a quiet device", () => {
  it("counts whole working days only", () => {
    expect(missedWeekdays(on(5), on(6))).toBe(0);
    expect(missedWeekdays(on(5), on(8))).toBe(2);
    expect(missedWeekdays(on(9), on(12))).toBe(0);
    expect(missedWeekdays(on(9), on(14))).toBe(2);
  });

  it("is noticed once two working days are missing, and never over a weekend", () => {
    expect(quietDevices([device(on(6))], on(8))).toEqual([]);
    expect(quietDevices([device(on(6))], on(9))).toMatchObject([{ kind: "gone", since: on(6) }]);
    expect(quietDevices([device(on(9))], on(12, 23))).toEqual([]);
  });

  it("is told apart from one that connects and records nothing", () => {
    expect(quietDevices([device(on(9), on(6))], on(9, 10))).toMatchObject([{ kind: "silent", since: on(6) }]);
  });

  it("is not one that was hardly used, or never connected", () => {
    expect(quietDevices([device(on(6), on(6), false), device(null), device(on(6), null)], on(20))).toEqual([]);
  });
});
