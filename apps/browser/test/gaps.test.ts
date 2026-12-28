import { newTrackerState, type NewMark } from "@kavri/core";
import { describe, expect, it } from "vitest";
import { hold, release, takeBack, UNDO_MS } from "../src/gaps.js";
import type { Saved } from "../src/storage.js";
import { newWatched, type Watched } from "../src/watch.js";

const mark = (id: string): NewMark => ({ id, at: 1, timeZone: "UTC", actor: { type: "person" }, kind: "stop" });
const [first, second] = [{ start: 100, end: 200 }, { start: 300, end: 400 }];
const settled = (...gaps: (typeof first)[]): Watched => ({ ...newWatched, tracker: { ...newTrackerState, settled: gaps } });
const saved = { watched: newWatched, events: [], marks: [mark("before")] } as unknown as Saved;
const answered = { ...saved, ...hold(saved, { watched: settled(first), events: [], marks: [mark("a")] }, first, "Call", 1_000) } as Saved;
const ids = (marks: readonly NewMark[] | undefined) => marks?.map(({ id }) => id);

describe("an answer about a gap", () => {
  it("is sent only once it can no longer be taken back", () => {
    expect(ids(answered.marks)).toEqual(["before"]);
    expect(release(answered, 1_000 + UNDO_MS - 1)).toBeUndefined();
    const sent = release(answered, 1_000 + UNDO_MS)!;
    expect([ids(sent.marks), sent.held]).toEqual([["before", "a"], undefined]);
  });

  it("leaves the gap open again when taken back, and others settled", () => {
    const { held, watched, marks } = takeBack({ ...answered, watched: settled(second, first) }, first.start)!;
    expect([held, watched!.tracker.settled, marks]).toEqual([undefined, [second], undefined]);
    expect(takeBack(answered, second.start)).toBeUndefined();
    expect(takeBack(saved, first.start)).toBeUndefined();
  });

  it("is not lost when the next gap is answered", () => {
    const next = hold(answered, { watched: settled(first, second), events: [], marks: [mark("b")] }, second, undefined, 2_000);
    expect([ids(next.marks), ids(next.held!.marks)]).toEqual([["before", "a"], ["b"]]);
  });
});
