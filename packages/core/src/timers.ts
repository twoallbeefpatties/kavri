import { defaultSessionOptions } from "./sessions.js";
import type { Actor, Timestamp, WorkContext } from "./types.js";

/**
 * Something a person or agent said, as opposed to activity that was noticed.
 * Marks are only ever added. Timers are worked out from them, so marks saved
 * offline can arrive late and in any order.
 */
export type Mark = NewMark & { receivedAt?: Timestamp };

export type NewMark = {
  /** Unique per mark, so a retried upload is counted once. */
  id: string;
  at: Timestamp;
  timeZone: string;
  actor: Actor;
} & (
  | { kind: "start"; context: WorkContext; /** The task it was started from. */ taskId?: string }
  /** `started` says which timer it means, by its start, so one that arrives late cannot end another. Without it, it ends whichever runs. */
  | { kind: "stop"; started?: Timestamp }
  /** Recording was turned off here on purpose, so a session must not carry on across it. Timers are not affected. */
  | { kind: "pause"; /** An older extension does not say. */ reason?: "paused" | "manual" | "skipped" }
  /** VS Code was last seen open here, and is open again. Only explains a gap, and changes no time. */
  | { kind: "closed" }
  /** When this device last had input before a break, and when input came back. Neither says that recording stopped. */
  | { kind: "away" | "back" }
  | { kind: "note"; text: string }
  /** A git commit, to show beside the time. Its ID is the commit's, and its text the first line of the message. It is never time. */
  | { kind: "commit"; context: WorkContext; text: string }
  /** Changes a note, without touching the mark that made it. The target is the note's ID in a review. */
  | { kind: "edit"; target: string; text: string }
  /** Takes a note or commit off the timesheet, and puts it back. */
  | { kind: "remove" | "restore"; target: string }
);

export interface Timer {
  /** ID of the mark that started it. */
  id: string;
  actor: Actor;
  context: WorkContext;
  taskId?: string;
  start: Timestamp;
  /** Missing while the timer runs. */
  end?: Timestamp;
  timeZone: string;
}

/**
 * Timers in order of their start. Starting one stops the last, so a person has one at a time,
 * and so does each agent. A stop does nothing if nothing runs, or another timer than it was for.
 */
export function buildTimers(marks: readonly Mark[]): Timer[] {
  const timers: Timer[] = [];
  const running = new Map<string, Timer>();

  for (const mark of [...marks].sort((a, b) => a.at - b.at)) {
    if (mark.kind !== "start" && mark.kind !== "stop") continue;
    const who = mark.actor.type === "agent" ? `agent:${mark.actor.id}` : "person";
    const current = running.get(who);
    // The timer it was for has ended already, such as by a start on another device.
    if (mark.kind === "stop" && mark.started !== undefined && current?.start !== mark.started) continue;
    if (current) current.end = mark.at;
    running.delete(who);
    if (mark.kind === "start") {
      const { id, actor, context, taskId, at, timeZone } = mark;
      const timer: Timer = { id, actor, context, ...(taskId && { taskId }), start: at, timeZone };
      timers.push(timer);
      running.set(who, timer);
    }
  }
  return timers;
}

/** The device clock was ahead of the server's by more than is normal, so the time is wrong. */
export function isClockAhead(
  item: { at: Timestamp; receivedAt?: Timestamp },
  toleranceMs = defaultSessionOptions.clockToleranceMs,
): boolean {
  return item.receivedAt !== undefined && item.at > item.receivedAt + toleranceMs;
}
