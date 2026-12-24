import {
  defaultSessionOptions,
  isWaiting,
  itemsOf,
  shortKey,
  total,
  type Range,
  type Review,
  type Timer,
  type TimerTask,
  type Update,
  type WorkContext,
} from "@kavri/core";

export type Mode = "automatic" | "manual";

export interface Problem {
  icon: "plug" | "warning" | "cloud-offline" | "error";
  text: string;
  /** What to offer, as a command. */
  fix: { title: string; command: string };
}

export type TaskName = Pick<TimerTask, "id" | "key" | "name">;

/** One line of today's list. */
export interface Line {
  context: WorkContext;
  task?: TaskName | undefined;
  start: number;
  length: number;
  source: "activity" | "timer" | "accepted";
}

/** Everything the status bar, menu, and sidebar show. */
export interface View {
  mode: Mode;
  paused: boolean;
  /** Whether work in this window is recorded without a timer. Only means something in automatic mode. */
  recording: "on" | "paused" | "skipped" | "nothing";
  /** Whether this computer tells when it last had input. Without that, breaks are less exact. */
  seesBreaks: boolean;
  problem?: Problem | undefined;
  running?: (Pick<Timer, "context" | "start"> & { task?: TaskName | undefined }) | undefined;
  /** The recorded session that is still going. */
  session?: Line | undefined;
  /** The open repo, to fill in a new timer's label. */
  here?: WorkContext | undefined;
  /** Tasks a new timer can be for, the likeliest first. */
  tasks: TimerTask[];
  /** Newest first. Empty until the server has answered. */
  lines: Line[];
  /** Today's time without the running timer. Undefined until the server has answered. */
  total?: number | undefined;
  dayStart: number;
  toReview: number;
  /** This extension and the server are from different releases. */
  update?: Update | undefined;
}

/** Only the person's own time. An agent's is never added to it. */
export function dayView(review: Review | undefined, day: Range, now: number, tasks: readonly TimerTask[] = []) {
  if (!review) return { lines: [], toReview: 0, dayStart: day.start, busyUntil: 0 };
  const items = itemsOf(review).filter((item) => item.actor.type === "person" && item.status !== "deleted");
  const lines = items
    .map(
      (item): Line => ({
        context: item.context,
        task: taskName(tasks, item.taskId),
        start: item.start,
        length: item.end - item.start,
        source: item.status === "draft" ? item.source : "accepted",
      }),
    )
    .reverse();
  const last = lines.find((line) => line.source === "activity");
  const idle = review.idleMinutes === undefined ? defaultSessionOptions.idleTimeoutMs : review.idleMinutes * 60_000;
  const goingOn = last && now - (last.start + last.length) <= idle;
  return {
    lines,
    total: total(items, day),
    dayStart: day.start,
    toReview: items.filter(isWaiting).length,
    session: goingOn ? last : undefined,
    busyUntil: Math.max(0, ...items.map((item) => item.end)),
  };
}

export function taskName(tasks: readonly TimerTask[], id: string | undefined): TaskName | undefined {
  const task = id === undefined ? undefined : tasks.find((task) => task.id === id);
  return task && { id: task.id, key: task.key, name: task.name };
}

/** An unchanged suggestion keeps the exact repo and branch. Anything else is a label of its own. */
export function contextFrom(text: string, here: WorkContext | undefined): WorkContext | undefined {
  const label = text.trim().slice(0, 500);
  if (!label) return undefined;
  return here && (label === shortKey(here.key) || label === here.key) ? here : { key: label };
}

export function nameOf({ key, branch }: WorkContext): string {
  return branch === undefined ? shortKey(key) : `${shortKey(key)}, ${branch}`;
}

export function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

/** Short enough for the status bar, where "$(name)" in a label would turn into an icon. */
export function statusLabel(context: WorkContext): string {
  const name = shortKey(context.key).replaceAll("$(", "$ (");
  return name.length > 40 ? `${name.slice(0, 39)}…` : name;
}
