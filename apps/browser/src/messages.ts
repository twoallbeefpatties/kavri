import type { GapChoice, TimerTask, Update, WorkContext } from "@kavri/core";
import type { Group } from "./today.js";
import type { Problem } from "./storage.js";
import type { Site } from "./sites.js";

export type Switch = "manual" | "asksGaps" | "suggestsTasks";

/** What the popup and the settings page ask the worker, which is the only one that changes anything. */
export type Ask =
  | { type: "view" | "refresh" }
  | { type: "resume" | "disconnect" | "stop" | "cancelSignIn" }
  | { type: "pause"; minutes?: number }
  | { type: "signIn"; url: string }
  | { type: "start"; label: string; taskId?: string }
  | { type: "note"; text: string }
  | { type: "gap"; start: number; choice: GapChoice; label?: string }
  | { type: "undoGap"; start: number }
  | { type: "switch"; key: Switch; on: boolean }
  | { type: "add"; site: Site }
  | { type: "remove"; site: Site };

export interface Today {
  groups: Group[];
  /** Without the timer that runs. */
  total: number;
  dayStart: number;
}

/** Never holds the token, or the secret of a sign-in. */
export interface View {
  server?: string;
  signingIn?: { url: string; code: string; page: string };
  signInProblem?: string;
  sites: Site[];
  manual: boolean;
  asksGaps: boolean;
  suggestsTasks: boolean;
  paused: boolean;
  pausedUntil?: number;
  /** The label that is being recorded now, and for how long, once the server has said. */
  label?: string;
  recordedFor?: number;
  running?: { context: WorkContext; start: number; task?: { key: string; name: string } };
  today?: Today;
  tasks: TimerTask[];
  gap?: { start: number; end: number; away: boolean; label: string };
  /** The last answer about a gap, while it can be taken back. */
  undo?: { start: number; end: number; label?: string; until: number } | undefined;
  waiting: number;
  refused: number;
  problem?: Problem;
  clockAhead: number;
  /** This extension and the server are from different releases. */
  update?: Update;
}

export type Answer = { view: View; error?: string };

export const ask = (message: Ask): Promise<Answer> => chrome.runtime.sendMessage(message);
