import type { WorkContext } from "@kavri/core";
import type { Settings } from "./settings.js";
import type { GapChoice, Mode, View } from "./view.js";

/** The only commands a page may run. */
export const PAGE_COMMANDS = [
  "kavri.startTimer",
  "kavri.stopTimer",
  "kavri.pause",
  "kavri.resume",
  "kavri.reviewToday",
  "kavri.connect",
  "kavri.openSignInPage",
  "kavri.cancelSignIn",
  "kavri.disconnect",
  "kavri.showLog",
  "kavri.showUpdate",
  "kavri.update",
  "kavri.retry",
  "kavri.openSettings",
  "kavri.chooseSkippedRepos",
  "kavri.changeServer",
] as const;
export type PageCommand = (typeof PAGE_COMMANDS)[number];

export type FromPage =
  | { type: "ready" }
  | { type: "command"; command: string }
  | { type: "start"; context: WorkContext; taskId?: string }
  | { type: "note"; text: string }
  | { type: "gap"; start: number; choice: GapChoice }
  | { type: "mode"; mode: Mode }
  | { type: "set"; key: keyof Settings; value: unknown };

export type ToSidebar = { type: "view"; view: View };
export type ToSettings = {
  type: "settings";
  settings: Settings;
  server: { url: string; state: string; connected: boolean };
};
