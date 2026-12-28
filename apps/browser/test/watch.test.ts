import { awayPeriods, buildSessions, type NewEvent, type NewMark } from "@kavri/core";
import { beforeEach, describe, expect, it } from "vitest";
import { act, endWatch, isPaused, newWatched, watch, type Watched, type Watching } from "../src/watch.js";

const MIN = 60_000;
const START = Date.UTC(2026, 0, 5, 9);
const repo = "github.com/acme/site";

let watched: Watched;
let events: NewEvent[];
let marks: NewMark[];
let first: boolean;
let ids: number;
const options = { newId: () => `id-${ids++}`, timeZone: () => "UTC", reportsAway: true, reportsStops: true, idleMs: 15 * MIN };

const keep = (result: Watching) => {
  // Everything has to survive being written down between looks.
  watched = JSON.parse(JSON.stringify(result.watched));
  events.push(...result.events);
  marks.push(...result.marks);
};
/** @param label what is in front, `input` when the computer was last used */
function look(minutes: number, label: string | undefined, input: number | undefined = minutes, minute = true) {
  const at = START + minutes * MIN;
  keep(watch(watched, { at, label, input: input === undefined ? undefined : START + input * MIN, first, minute }, options));
  first = false;
}
const minutesOf = (list: { at: number }[]) => list.map(({ at }) => (at - START) / MIN);
function sessions() {
  const stored = events.map((event) => ({ ...event, deviceId: "browser" }));
  const away = awayPeriods(marks.filter((mark) => mark.kind === "away" || mark.kind === "back") as never, events);
  const pauses = marks.filter(({ kind }) => kind === "pause");
  return buildSessions(stored, {}, pauses, away).sessions.map(({ context, start, end }) => [context.key, (start - START) / MIN, (end - START) / MIN]);
}

beforeEach(() => {
  watched = newWatched;
  events = [];
  marks = [];
  first = true;
  ids = 0;
});

describe("watching", () => {
  it("records a page while it is in front and in use", () => {
    for (let minute = 0; minute <= 10; minute++) look(minute, repo);
    expect(sessions()).toEqual([[repo, 0, 10]]);
    expect(Object.keys(events[0]!).sort()).toEqual(["actor", "at", "context", "id", "timeZone"]);
    expect(events[0]!.context).toEqual({ key: repo });
  });

  it("records nothing elsewhere, and is exact about when the page was left", () => {
    look(0, repo);
    look(1, repo);
    look(1.5, undefined, 1.5, false);
    for (let minute = 2; minute < 30; minute++) look(minute, undefined);
    expect(minutesOf(events)).toEqual([0, 1, 1.5]);
    expect(marks).toEqual([]);
  });

  it("starts a new session when switching to another page", () => {
    for (let minute = 0; minute <= 5; minute++) look(minute, repo);
    look(5.5, "docs.example.com", 5.5, false);
    for (let minute = 6; minute <= 10; minute++) look(minute, "docs.example.com");
    expect(sessions()).toEqual([[repo, 0, 5.5], ["docs.example.com", 5.5, 10]]);
  });

  it("does not count a page that is open with nobody there", () => {
    for (let minute = 0; minute <= 5; minute++) look(minute, repo);
    for (let minute = 6; minute <= 14; minute++) look(minute, repo, 5);
    for (let minute = 15; minute <= 20; minute++) look(minute, repo);
    // As in VS Code, coming back can be said twice. It means the same.
    expect(new Set(marks.map(({ kind, at }) => `${kind} ${(at - START) / MIN}`))).toEqual(new Set(["away 5", "back 15"]));
    expect(sessions()).toEqual([[repo, 0, 5], [repo, 15, 20]]);
  });

  it("does not count a page that comes to the front by itself", () => {
    look(10, repo, 2, false);
    expect(events).toEqual([]);
  });

  it("keeps quiet about every other tab switch on the same page", () => {
    look(0, repo);
    for (let i = 1; i < 20; i++) look(i / 60, repo, i / 60, false);
    expect(events).toHaveLength(1);
  });

  it("does not carry a page over from before the browser was closed", () => {
    look(0, repo);
    first = true;
    look(8, undefined);
    look(9, "docs.example.com");
    expect(minutesOf(events)).toEqual([0, 9]);
    expect(marks).toEqual([]);
  });

  it("says nothing about being away long after the last recorded work", () => {
    look(0, repo);
    for (let minute = 1; minute < 200; minute++) look(minute, undefined);
    for (let minute = 200; minute < 210; minute++) look(minute, undefined, 199);
    expect(marks).toEqual([]);
  });

  it("holds back what an older server would refuse", () => {
    const old = { ...options, reportsAway: false, reportsStops: false };
    const at = START + 10 * MIN;
    look(0, repo);
    const later = watch(watched, { at, label: repo, input: at, first: false, minute: true }, old);
    expect(later.marks).toEqual([]);
    expect(endWatch(later.watched, at, old, true).marks).toEqual([expect.not.objectContaining({ reason: "paused" })]);
  });
});

describe("pausing", () => {
  it("ends the session, so a short pause is not counted", () => {
    look(0, repo);
    look(1, repo);
    keep(endWatch(watched, START + MIN, options, true));
    expect(watched.tracker.paused).toBe(true);
    expect(marks).toEqual([expect.objectContaining({ kind: "pause", reason: "paused", at: START + MIN })]);
    watched = { ...watched, tracker: { ...watched.tracker, paused: false } };
    look(8, repo);
    look(9, repo);
    expect(sessions()).toEqual([[repo, 0, 1], [repo, 8, 9]]);
  });

  it("does not cut what another device records long after", () => {
    look(0, repo);
    keep(endWatch(watched, START + 60 * MIN, options, true));
    expect(marks).toEqual([]);
  });

  it("ends by itself when it was for a set time", () => {
    look(0, repo);
    keep(endWatch(watched, START, options, true, { minutes: 30 }));
    expect(isPaused(watched, START + 29 * MIN)).toBe(true);
    expect(isPaused(watched, START + 30 * MIN)).toBe(false);
    keep(endWatch(watched, START, options, true));
    expect(isPaused(watched, START + 30 * 24 * 60 * MIN)).toBe(true);
  });

  it("says why when only timers are to count", () => {
    look(0, repo);
    keep(endWatch(watched, START + MIN, options, false, { why: "manual" }));
    expect(isPaused(watched, START + MIN)).toBe(false);
    expect(marks).toEqual([expect.objectContaining({ kind: "pause", reason: "manual" })]);
  });
});

describe("timers", () => {
  it("run on while the browser is closed, and go on recording the page", () => {
    look(0, repo);
    keep(act(watched, START + MIN, options, (tracker) => void tracker.start({ key: "Client call" }, START + MIN)));
    first = true;
    look(5, repo);
    expect(marks).toEqual([expect.objectContaining({ kind: "start", at: START + MIN })]);
    expect(watched.tracker.running).toMatchObject({ context: { key: "Client call" } });
    expect(minutesOf(events)).toEqual([0, 5]);
  });
});

it("a switch between two recorded sites is at one moment, whatever their IDs", () => {
  for (const newId of [() => `id-${100 - ids++}`, () => `id-${ids++}`]) {
    [watched, events, marks, first] = [newWatched, [], [], true];
    const at = (minutes: number, label: string) => {
      const now = START + minutes * MIN;
      keep(watch(watched, { at: now, label, input: now, first, minute: Number.isInteger(minutes) }, { ...options, newId }));
      first = false;
    };
    for (const minute of [0, 1, 2]) at(minute, "a.example");
    at(2.5, "b.example");
    at(3, "b.example");
    expect(sessions()).toEqual([["a.example", 0, 2.5], ["b.example", 2.5, 3]]);
  }
});
