import { expect, it } from "vitest";
import { idleClock, LastInput, noClock } from "../src/idle-clock.js";

const MIN = 60_000;

it("turns idle times into the time of the last input", () => {
  const inputs = new LastInput();
  expect(inputs.at(5_000, 100_000)).toBe(95_000);
  expect(inputs.at(65_000, 160_020)).toBe(95_000);
  expect(inputs.at(10_000, 220_000)).toBe(210_000);
});

it("does not take a computer that wakes by itself for someone typing", () => {
  const inputs = new LastInput();
  const left = inputs.at(30_000, 10 * MIN);
  // The count stood still for an hour of sleep, then went on for 20 seconds, twice.
  expect(inputs.at(50_000, 70 * MIN)).toBe(left);
  expect(inputs.at(70_000, 130 * MIN)).toBe(left);
  expect(inputs.at(130_000, 131 * MIN)).toBe(left);
  expect(inputs.at(1_000, 132 * MIN)).toBe(132 * MIN - 1_000);
});

it("takes real input right after waking", () => {
  const inputs = new LastInput();
  inputs.at(30_000, 10 * MIN);
  expect(inputs.at(2_000, 70 * MIN)).toBe(70 * MIN - 2_000);
});

it("says that it does not work where it cannot", async () => {
  expect([noClock.works, await noClock.read(), idleClock("aix").works]).toEqual([false, undefined, false]);
});

it.runIf(process.platform === "win32")("reads this Windows computer", async () => {
  const clock = idleClock();
  try {
    let idle: number | undefined;
    for (let i = 0; i < 50 && clock.works && idle === undefined; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      idle = await clock.read();
    }
    expect(idle).toBeGreaterThanOrEqual(0);
  } finally {
    clock.dispose();
  }
});

// Checks the real command. The computers that run these tests elsewhere may have no screen or input.
it.runIf(process.platform === "darwin" && !process.env.CI)("reads this Mac", async () => {
  const clock = idleClock();
  expect(await clock.read()).toBeGreaterThanOrEqual(0);
  expect(clock.works).toBe(true);
});
