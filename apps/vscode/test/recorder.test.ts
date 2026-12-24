import type { NewEvent, WorkContext } from "@kavri/core";
import { beforeEach, describe, expect, it } from "vitest";
import { HEARTBEAT_MS, Recorder } from "../src/recorder.js";

let now: number;
let context: WorkContext | undefined;
let saved: NewEvent[];
let recorder: Recorder;

const working = { focused: true, active: true };
const tick = (after = HEARTBEAT_MS) => {
  now += after;
  recorder.tick();
};

beforeEach(() => {
  now = 1_000_000;
  context = { key: "app", branch: "main" };
  saved = [];
  let id = 0;
  recorder = new Recorder({
    context: () => context,
    save: (event) => saved.push(event),
    newId: () => `e${id++}`,
    now: () => now,
    timeZone: () => "America/Chicago",
  });
});

it("records on focus, then once per heartbeat", () => {
  recorder.windowChanged(working);
  tick();
  tick();
  expect(saved.map((event) => event.at)).toEqual([1_000_000, 1_060_000, 1_120_000]);
  expect(saved[0]).toEqual({
    id: "e0",
    at: 1_000_000,
    timeZone: "America/Chicago",
    actor: { type: "person" },
    context: { key: "app", branch: "main" },
  });
});

it("records nothing in the background or while the person is away", () => {
  recorder.windowChanged({ focused: false, active: true });
  tick();
  context = { key: "other" };
  recorder.contextChanged();
  expect(saved).toEqual([]);

  recorder.windowChanged(working);
  recorder.windowChanged({ focused: true, active: false });
  tick();
  context = { key: "app" };
  recorder.contextChanged();
  expect(saved).toHaveLength(1);
});

it("records the return to the window or keyboard at once", () => {
  recorder.windowChanged(working);
  recorder.windowChanged({ focused: true, active: false });
  recorder.windowChanged(working);
  recorder.windowChanged({ focused: false, active: true });
  recorder.windowChanged({ focused: true, active: true });
  expect(saved).toHaveLength(3);
});

it("records a new repo or branch at once, but not an unchanged one", () => {
  recorder.windowChanged(working);
  recorder.contextChanged();
  expect(saved).toHaveLength(1);
  context = { key: "app", branch: "feature" };
  recorder.contextChanged();
  context = { key: "other", branch: "feature" };
  recorder.contextChanged();
  expect(saved.slice(1).map((event) => event.context)).toEqual([
    { key: "app", branch: "feature" },
    { key: "other", branch: "feature" },
  ]);
});

it("waits for the repo to be known", () => {
  context = undefined;
  recorder.windowChanged(working);
  tick();
  expect(saved).toEqual([]);
  context = { key: "app" };
  recorder.contextChanged();
  expect(saved).toHaveLength(1);
});

it("does not count waking from sleep as work", () => {
  recorder.windowChanged(working);
  tick(8 * 3_600_000);
  expect(saved).toHaveLength(1);
  tick();
  expect(saved).toHaveLength(2);
});

it("says the person is working even when nothing is recorded", () => {
  let seen = 0;
  context = undefined;
  recorder = new Recorder({ context: () => context, save: (event) => saved.push(event), newId: () => "x", now: () => now, working: () => seen++ });
  recorder.recordNow();
  expect(seen).toBe(0);
  recorder.windowChanged(working);
  tick();
  expect([seen, saved]).toEqual([2, []]);
  context = { key: "app" };
  recorder.recordNow();
  expect(saved).toHaveLength(1);
});

describe("when the computer tells its last input", () => {
  let input: number;
  beforeEach(() => {
    input = now;
    let id = 0;
    recorder = new Recorder({ context: () => context, save: (event) => saved.push(event), lastInput: () => input, newId: () => `e${id++}`, now: () => now });
    recorder.windowChanged(working);
  });
  const times = () => saved.map(({ at }) => at - 1_000_000);

  it("needs input, whatever VS Code says", () => {
    tick();
    tick();
    expect(times()).toEqual([0]);
  });
  it("counts scrolling, at the moment of the input", () => {
    recorder.windowChanged({ focused: true, active: false });
    input = now + 50_000;
    tick();
    expect(times()).toEqual([0, 50_000]);
  });
  it("counts up to the moment the person leaves for another app", () => {
    now += 30_000;
    input = now;
    recorder.windowChanged({ focused: false, active: true });
    input = now + 40_000;
    tick();
    expect(times()).toEqual([0, 30_000]);
  });
  it("records nothing if a window comes to the front with nobody there", () => {
    recorder.windowChanged({ focused: false, active: false });
    now += 10 * 60_000;
    recorder.windowChanged({ focused: true, active: true });
    expect(times()).toEqual([0]);
  });
});
