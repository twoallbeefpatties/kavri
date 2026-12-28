import { shortKey, type Gap, type Line, type TaskName, type Timer, type TimerTask, type Update, type WorkContext } from "@kavri/core";

export { clock, contextFrom, dayView, lastGap, taskName, type Gap, type GapChoice, type Line, type TaskName } from "@kavri/core";

export type Mode = "automatic" | "manual";

export interface Problem {
  icon: "plug" | "warning" | "cloud-offline" | "error";
  text: string;
  /** What to offer, as a command. */
  fix: { title: string; command: string };
}

/** Everything the status bar, menu, and sidebar show. */
export interface View {
  mode: Mode;
  paused: boolean;
  /** When a pause ends by itself. */
  pausedUntil?: number | undefined;
  /** Whether work in this window is recorded without a timer. Only means something in automatic mode. */
  recording: "on" | "paused" | "skipped" | "nothing";
  /** Whether this computer tells when it last had input. Without that, breaks are less exact. */
  seesBreaks: boolean;
  problem?: Problem | undefined;
  /** The code to compare with the browser, while the person signs in there. */
  signingIn?: string | undefined;
  running?: (Pick<Timer, "context" | "start"> & { task?: TaskName | undefined }) | undefined;
  /** The recorded session that is still going. */
  session?: Line | undefined;
  /** The open repo, to fill in a new timer's label. */
  here?: WorkContext | undefined;
  /** Tasks a new timer can be for, the likeliest first. */
  tasks: TimerTask[];
  /** Newest first. Empty until the server has answered. */
  lines: Line[];
  /** The person's notes today, newest first. */
  notes: { at: number; text: string }[];
  /** The latest gap that the person may want to count. */
  gap?: Gap | undefined;
  /** Today's time without the running timer. Undefined until the server has answered. */
  total?: number | undefined;
  dayStart: number;
  toReview: number;
  /** This extension and the server are from different releases. */
  update?: Update | undefined;
}

export function nameOf({ key, branch }: WorkContext): string {
  return branch === undefined ? shortKey(key) : `${shortKey(key)}, ${branch}`;
}

/** Short enough for the status bar, where "$(name)" in a label would turn into an icon. */
export function statusLabel(context: WorkContext): string {
  const name = shortKey(context.key).replaceAll("$(", "$ (");
  return name.length > 40 ? `${name.slice(0, 39)}…` : name;
}
