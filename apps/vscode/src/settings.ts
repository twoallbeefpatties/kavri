import * as vscode from "vscode";
import type { Mode } from "./view.js";

/** Defaults and descriptions are in package.json, so they also show in VS Code's own settings. */
export interface Settings {
  trackingMode: Mode;
  skipRepos: string[];
  fillLabel: boolean;
  remindAfterMinutes: number;
  whenAway: "ask" | "keep" | "stop";
  showTime: boolean;
  recordCommits: boolean;
}

/** Someone can type anything into settings.json, so values that make no sense fall back. */
export function readSettings(): Settings {
  const config = vscode.workspace.getConfiguration("tymora");
  const repos: unknown = config.get("skipRepos");
  const remind = Number(config.get("remindAfterMinutes"));
  const away = config.get("whenAway");
  return {
    trackingMode: config.get("trackingMode") === "manual" ? "manual" : "automatic",
    skipRepos: Array.isArray(repos) ? repos.filter((repo) => typeof repo === "string") : [],
    fillLabel: config.get("fillLabel") !== false,
    remindAfterMinutes: Number.isFinite(remind) && remind >= 0 ? remind : 10,
    whenAway: away === "keep" || away === "stop" ? away : "ask",
    showTime: config.get("showTime") !== false,
    recordCommits: config.get("recordCommits") !== false,
  };
}

/** The settings are "machine" scoped: no repo can change them, and Settings Sync leaves them alone. */
export async function saveSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  try {
    await vscode.workspace.getConfiguration("tymora").update(key, value, vscode.ConfigurationTarget.Global);
  } catch (error) {
    void vscode.window.showErrorMessage(
      `Tymora could not save that setting. ${error instanceof Error ? error.message : ""}`.trim(),
    );
  }
}

export function serverUrl(): string {
  return vscode.workspace.getConfiguration("tymora").get<string>("serverUrl", "").trim();
}
