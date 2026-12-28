import type { Line, TaskName } from "@kavri/core";

/** Everything done today for one task, or for one repo or label without a task. */
export interface Group {
  label: string;
  task?: TaskName | undefined;
  /** Of the latest stretch. */
  start: number;
  end: number;
  /** All stretches together, never the time between them. */
  length: number;
  count: number;
}

/** Keeps the order, so what was done last stays first. */
export function groupLines(lines: readonly Pick<Line, "context" | "task" | "start" | "length">[]): Group[] {
  const groups = new Map<string, Group>();
  for (const { context, task, start, length } of lines) {
    const key = JSON.stringify([context.key, task?.id]);
    const group = groups.get(key);
    if (group) {
      group.length += length;
      group.count++;
    } else groups.set(key, { label: context.key, ...(task && { task }), start, end: start + length, length, count: 1 });
  }
  return [...groups.values()];
}
