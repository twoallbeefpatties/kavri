import type { Update } from "@kavri/core";
import type { Problem } from "./storage.js";
import type { Site } from "./sites.js";

/** What the popup and the settings page ask the worker, which is the only one that changes anything. */
export type Ask =
  | { type: "view" }
  | { type: "pause" | "resume" | "disconnect" }
  | { type: "connect"; url: string; token: string }
  | { type: "add"; site: Site }
  | { type: "remove"; site: Site };

/** Never holds the token. */
export interface View {
  server?: string;
  sites: Site[];
  paused: boolean;
  /** The label that is being recorded now. */
  label?: string;
  waiting: number;
  refused: number;
  problem?: Problem;
  clockAhead: number;
  /** This extension and the server are from different releases. */
  update?: Update;
}

export type Answer = { view: View; error?: string };

export const ask = (message: Ask): Promise<Answer> => chrome.runtime.sendMessage(message);
