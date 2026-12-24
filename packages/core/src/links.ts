import type { WorkContext } from "./types.js";

/** What a stretch of time is for. A task sets the project, so the two always agree. */
export interface Links {
  projectId?: string;
  taskId?: string;
  workTypeId?: string;
}

/**
 * The task key in a branch name, such as `BOOK-12` in `feature/book-12-reminders`.
 * Only a suggestion: a person decides whether the time belongs to it.
 */
export function keyInBranch(branch: string | undefined, keys: Iterable<string>): string | undefined {
  if (!branch) return undefined;
  const name = `-${branch.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-`;
  for (const key of keys) if (name.includes(`-${key.toLowerCase()}-`)) return key;
  return undefined;
}

/** A task a timer can be started for. Holds no more than starting one needs. */
export interface TimerTask {
  id: string;
  /** Such as `BOOK-12`. */
  key: string;
  name: string;
  column: "todo" | "doing" | "review" | "done";
  projectName: string;
  /** Repos and labels whose time belongs to its project. */
  repos: string[];
  /** Given to the person asking. */
  mine: boolean;
}

/** Tasks that are not done, the likeliest first: the one on the branch, then the person's own, then the open repo's. */
export function openTasks(tasks: readonly TimerTask[], here: WorkContext | undefined): TimerTask[] {
  const rank = (task: TimerTask) => {
    if (isOnBranch(task, here)) return 0;
    const near = here !== undefined && task.repos.includes(here.key);
    return task.mine ? (near ? 1 : 2) : near ? 3 : 4;
  };
  return tasks
    .filter((task) => task.column !== "done")
    .map((task) => ({ task, rank: rank(task) }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ task }) => task);
}

export function isOnBranch(task: TimerTask, here: WorkContext | undefined): boolean {
  return keyInBranch(here?.branch, [task.key]) !== undefined;
}

/** What a timer for a task is labeled with: the open repo if the task belongs to it, or else its project. */
export function contextForTask(task: TimerTask, here: WorkContext | undefined): WorkContext {
  if (here && (task.repos.includes(here.key) || isOnBranch(task, here))) return here;
  return { key: task.repos.length === 1 ? task.repos[0]! : task.projectName };
}
