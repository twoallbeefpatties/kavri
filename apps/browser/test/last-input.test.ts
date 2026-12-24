import { describe, expect, it } from "vitest";
import { lastInput } from "../src/last-input.js";

const NOW = 1_800_000_000_000;

/** A computer last touched this many seconds ago. */
function computer(seconds: number) {
  const asked: number[] = [];
  const ask = async (within: number) => {
    asked.push(within);
    return seconds < within ? ("active" as const) : ("idle" as const);
  };
  return { ask, asked };
}

describe("last input", () => {
  it.each([16, 47, 61, 300, 3599])("finds input from %i seconds ago to the second", async (seconds) => {
    const { ask, asked } = computer(seconds);
    const at = (await lastInput(ask, NOW))!;
    expect(NOW - at).toBeGreaterThanOrEqual(seconds * 1000);
    expect(NOW - at).toBeLessThanOrEqual((seconds + 1) * 1000);
    expect(Math.min(...asked)).toBe(15);
  });

  it("takes input in the last seconds for now", async () => {
    expect(await lastInput(computer(3).ask, NOW)).toBe(NOW);
  });

  it("gives the same answer for the same input, however often it looks", async () => {
    let known = (await lastInput(computer(40).ask, NOW))!;
    for (let minute = 1; minute < 10; minute++) {
      const again = await lastInput(computer(40.5 + minute * 60).ask, NOW + minute * 60_000, known);
      expect(again).toBe(known);
      known = again!;
    }
  });

  it("keeps the last one it knew behind a locked screen", async () => {
    expect(await lastInput(async () => "locked", NOW, NOW - 5000)).toBe(NOW - 5000);
    expect(await lastInput(async () => "locked", NOW)).toBeUndefined();
  });

  it("knows nothing of a computer left alone for longer than it asks about", async () => {
    expect(await lastInput(computer(100_000).ask, NOW)).toBeUndefined();
  });
});
