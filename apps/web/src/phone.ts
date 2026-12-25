import { shortKey, type Item, type Timer, type WorkContext } from "@kavri/core";
import { find, labelFor, type Catalog } from "./work.js";

/** What the simple screen for phones offers. Uses no browser API. */
export interface Switch {
  id: string;
  name: string;
  /** The task's project, or nothing for a repo or label. */
  about?: string;
  context: WorkContext;
  taskId?: string;
}

const MOST_LABELS = 4;
const MOST_TASKS = 3;

/** What the person is likely to work on next: what they did last, then their own tasks, those in progress first. */
export function switchesOf({ items, running, catalog, me }: { items: readonly Item[]; running: Timer | undefined; catalog: Catalog; me: string }): Switch[] {
  const latest = [...items].sort((a, b) => b.end - a.end).map((item) => item.context.key);
  // A task's timer runs under a label too, and switching to just the label is still a change.
  const labels = [...new Set(latest)].filter((key) => running?.taskId !== undefined || key !== running?.context.key).slice(0, MOST_LABELS);
  const tasks = catalog.tasks
    .filter((task) => task.personId === me && !task.archived && task.column !== "done" && task.id !== running?.taskId)
    .sort((a, b) => Number(b.column === "doing") - Number(a.column === "doing"))
    .slice(0, MOST_TASKS);
  return [
    // No branch: a phone cannot know which one is checked out.
    ...labels.map((key) => ({ id: key, name: shortKey(key), context: { key } })),
    ...tasks.map((task) => {
      const project = find(catalog.projects, task.projectId);
      return { id: task.id, name: `${task.key} ${task.name}`, ...(project && { about: project.name }), context: { key: labelFor(project) }, taskId: task.id };
    }),
  ];
}
