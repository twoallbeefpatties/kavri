import { awayPeriods, buildSessions, gapKind, isClockAhead, Tracker, type ActivityEvent, type Mark, type NewMark, type TrackerState } from "@kavri/core";
import { describe, expect, it } from "vitest";
import { LastInput, LOOK_AGAIN_MS, SLEPT_MS } from "../src/idle-clock.js";
import { HEARTBEAT_MS, Recorder } from "../src/recorder.js";

/** The table under "When time counts" in the spec, run through the real recorder, tracker, and session rules. */

const MIN = 60_000;
const STEP = 5_000;
const T0 = Date.UTC(2026, 0, 5, 9);
type Doing = "code" | "scroll" | "browser" | "nothing" | "asleep";

interface Window {
  /** What happens at this computer, as [what, minutes]. */
  plan: [Doing, number][];
  /** Minutes during which a task shows progress. */
  progress?: [number, number];
  /** Windows with the same one share a computer. */
  computer?: string;
  /** Minutes that its clock is ahead. */
  ahead?: number;
  /** The computer does not say when it was last used. */
  blind?: boolean;
  /** The idle count stands still while it sleeps. */
  stands?: boolean;
  key?: string;
}

function run(windows: Window[]) {
  const events: ActivityEvent[] = [];
  const marks: (Mark & { deviceId: string })[] = [];
  const states = new Map<string, TrackerState>();
  let id = 0;
  let real = T0;

  const running = windows.map((window, index) => {
    const { plan, progress, computer = `c${index}`, ahead = 0, blind = false, stands = false, key = "app" } = window;
    const now = () => real + ahead * MIN;
    const first: TrackerState = {
      paused: false, recording: true, lastActive: 0, activeSince: 0, remindedAt: 0, lastInput: 0, lookedAt: 0, watchedSince: 0, away: false,
    } as unknown as TrackerState;
    const state = {
      read: () => states.get(computer) ?? first,
      update: (change: Partial<TrackerState>) => void states.set(computer, { ...(states.get(computer) ?? first), ...change }),
    };
    const save = (mark: NewMark) => marks.push({ ...mark, receivedAt: real, deviceId: computer });
    const tracker = new Tracker({ state, save, newId: () => `m${id++}`, now, timeZone: () => "UTC", reportsAway: () => true });
    let lastInput: number | undefined;
    const recorder = new Recorder({
      context: () => ({ key }),
      save: (event) => events.push({ ...event, deviceId: computer, receivedAt: real }),
      working: (at) => tracker.working(at),
      lastInput: () => lastInput,
      newId: () => `e${id++}`,
      now,
      timeZone: () => "UTC",
    });
    const inputs = new LastInput();
    let looked = false;
    let osInput = -Infinity;
    let codeInput = -Infinity;
    let window_ = { focused: false, active: false };
    let beat = T0;
    let again = Infinity;
    let slept = 0;

    const look = () => {
      if (blind) return;
      lastInput = inputs.at(now() - osInput - slept, now());
      tracker.observe(lastInput, !looked);
      looked = true;
    };
    return () => {
      const minute = (real - T0) / MIN;
      let until = 0;
      const doing = plan.find(([, length]) => minute < (until += length))?.[0] ?? "nothing";
      if (doing === "asleep") {
        if (stands) slept += STEP;
        return;
      }
      if (doing !== "nothing") {
        osInput = now();
        slept = 0;
      }
      if (doing === "code") codeInput = now();
      // VS Code's own rule: a click or key in the last minute, or progress that began while active.
      const shows = progress !== undefined && minute >= progress[0] && minute < progress[1];
      const active = now() - codeInput < MIN || (shows && window_.active);
      const focused = doing === "browser" ? false : doing === "nothing" ? window_.focused : true;
      if (focused !== window_.focused || active !== window_.active) {
        window_ = { focused, active };
        look();
        recorder.windowChanged(window_);
      }
      if (real - beat >= HEARTBEAT_MS || real >= again) {
        again = real - beat > SLEPT_MS && !blind ? real + LOOK_AGAIN_MS : Infinity;
        beat = real;
        look();
        recorder.tick();
      }
    };
  });

  const length = Math.max(...windows.map(({ plan }) => plan.reduce((sum, [, minutes]) => sum + minutes, 0)));
  for (; real <= T0 + length * MIN; real += STEP) for (const step of running) step();

  const kept = marks.filter((mark) => !isClockAhead(mark)).flatMap((mark) => (mark.kind === "away" || mark.kind === "back" ? [mark] : []));
  const activity = events.filter((event) => !isClockAhead(event)).sort((a, b) => a.at - b.at);
  const away = awayPeriods(kept, activity);
  const { sessions, rejected } = buildSessions(events, {}, [], away);
  const returns = kept.filter(({ kind }) => kind === "back").map(({ at }) => at);
  return {
    minutes: sessions.reduce((sum, { start, end }) => sum + end - start, 0) / MIN,
    sessions,
    gaps: sessions.slice(1).map((after, i) => gapKind({ start: sessions[i]!.end, end: after.start }, away, returns)),
    rejected: rejected.length,
  };
}

/** The goal in the spec: 2 minutes for each break. */
const near = (minutes: number, expected: number, within = 2) => {
  expect(minutes).toBeGreaterThanOrEqual(expected - within);
  expect(minutes).toBeLessThanOrEqual(expected + within);
};
const half: [Doing, number] = ["code", 30];

describe("time counts only while the person works", () => {
  it.each<[string, Window[], number]>([
    ["a 10 minute coffee", [{ plan: [half, ["nothing", 10], half] }], 60],
    ["a 45 minute lunch", [{ plan: [half, ["nothing", 45], half] }], 60],
    ["lunch while a task shows progress", [{ plan: [half, ["nothing", 45], half], progress: [25, 80] }], 60],
    ["a night, with a task that shows progress for 3 hours", [{ plan: [half, ["nothing", 600]], progress: [25, 210] }], 30],
    ["20 minutes of scrolling", [{ plan: [half, ["scroll", 20], half] }], 80],
    ["10 minutes in a browser", [{ plan: [half, ["browser", 10], half] }], 70],
    ["20 minutes in a browser", [{ plan: [half, ["browser", 20], half] }], 60],
    ["a lid closed for 10 minutes", [{ plan: [half, ["asleep", 10], half] }], 60],
    ["the same, if the idle count stands still", [{ plan: [half, ["asleep", 10], half], stands: true }], 60],
    ["a lid closed for 45 minutes", [{ plan: [half, ["asleep", 45], half] }], 60],
    ["a short pause to think", [{ plan: [half, ["nothing", 4], half] }], 64],
    ["two windows", [{ plan: [half, ["browser", 30]], computer: "a" }, { plan: [["browser", 30], half], computer: "a", key: "other" }], 60],
    ["two computers", [{ plan: [half, ["nothing", 30]] }, { plan: [["nothing", 30], half] }], 60],
    ["a computer left alone while another is used", [{ plan: [["code", 5], ["nothing", 55]] }, { plan: [["code", 60]] }], 60],
    ["another computer used right after leaving one", [{ plan: [["code", 30], ["nothing", 41.5]] }, { plan: [["nothing", 30], ["code", 1.5], ["browser", 10], ["code", 30]] }], 71.5],
    ["a clock that is behind", [{ plan: [["code", 60]], ahead: -10 }], 60],
  ])("%s", (_name, windows, expected) => near(run(windows).minutes, expected));

  it("adds up over a day of four breaks", () => {
    const plan: [Doing, number][] = [];
    for (let i = 0; i < 4; i++) plan.push(["code", 52], ["nothing", 10]);
    near(run([{ plan: [...plan, ["code", 52]] }]).minutes, 260, 5);
  });

  it("ends the session at the last input", () => {
    const [first] = run([{ plan: [half, ["nothing", 10], half] }]).sessions;
    near((first!.end - T0) / MIN, 30);
  });

  it("sets aside a clock that is ahead", () => {
    const { minutes, rejected } = run([{ plan: [["code", 60]], ahead: 10 }]);
    expect(minutes).toBe(0);
    expect(rejected).toBeGreaterThan(50);
  });

  it("records nothing while the computer wakes by itself", () => {
    const plan: [Doing, number][] = [half];
    for (let i = 0; i < 6; i++) plan.push(["asleep", 50], ["nothing", 2]);
    near(run([{ plan, stands: true }]).minutes, 30);
  });
});

describe("a gap says", () => {
  it("that the person was away, and for how long", () => {
    const { gaps } = run([{ plan: [half, ["nothing", 45], half] }]);
    expect(gaps).toHaveLength(1);
    near((gaps[0] as { away: number }).away / MIN, 45);
  });
  it("that the person was in another app", () => {
    expect(run([{ plan: [half, ["browser", 20], half] }]).gaps).toEqual(["present"]);
  });
  it("nothing where the computer does not tell", () => {
    expect(run([{ plan: [half, ["browser", 20], half], blind: true }]).gaps).toEqual([undefined]);
  });
});

it("works as before where the computer does not tell", () => {
  near(run([{ plan: [half, ["nothing", 10], half], blind: true }]).minutes, 70);
  near(run([{ plan: [half, ["nothing", 45], half], blind: true }]).minutes, 60);
});
