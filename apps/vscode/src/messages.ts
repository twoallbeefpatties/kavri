import type { WorkContext } from "@tymora/core";
import type { Settings } from "./settings.js";
import type { Mode, View } from "./view.js";

/** The only commands a page may run. */
export const PAGE_COMMANDS = [
  "tymora.startTimer",
  "tymora.stopTimer",
  "tymora.pause",
  "tymora.resume",
  "tymora.reviewToday",
  "tymora.connect",
  "tymora.disconnect",
  "tymora.showLog",
  "tymora.openSettings",
  "tymora.chooseSkippedRepos",
  "tymora.changeServer",
] as const;
export type PageCommand = (typeof PAGE_COMMANDS)[number];

export type FromPage =
  | { type: "ready" }
  | { type: "command"; command: string }
  | { type: "start"; context: WorkContext; taskId?: string }
  | { type: "note"; text: string }
  | { type: "mode"; mode: Mode }
  | { type: "set"; key: keyof Settings; value: unknown };

export type ToSidebar = { type: "view"; view: View };
export type ToSettings = {
  type: "settings";
  settings: Settings;
  server: { url: string; state: string; connected: boolean };
};
