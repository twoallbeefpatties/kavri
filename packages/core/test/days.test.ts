import { describe, expect, it } from "vitest";
import { splitByDay } from "../src/index.js";

const zone = "America/Chicago";
const at = (iso: string) => Date.parse(iso);
const hours = (start: string, end: string) =>
  splitByDay({ start: at(start), end: at(end) }, zone).map((s) => [s.date, (s.end - s.start) / 3_600_000]);

describe("splitByDay", () => {
  it("leaves a range within one day whole", () => {
    expect(hours("2026-01-05T15:00Z", "2026-01-05T17:00Z")).toEqual([["2026-01-05", 2]]);
  });

  it("splits at local midnight, not UTC midnight", () => {
    expect(hours("2026-01-06T05:00Z", "2026-01-06T07:30Z")).toEqual([
      ["2026-01-05", 1],
      ["2026-01-06", 1.5],
    ]);
  });

  it("handles the 23-hour and 25-hour days", () => {
    expect(hours("2026-03-08T06:00Z", "2026-03-09T05:00Z")).toEqual([["2026-03-08", 23]]);
    expect(hours("2026-11-01T05:00Z", "2026-11-02T06:00Z")).toEqual([["2026-11-01", 25]]);
  });

  it("returns nothing for an empty range", () => {
    expect(hours("2026-01-05T15:00Z", "2026-01-05T15:00Z")).toEqual([]);
  });
});
