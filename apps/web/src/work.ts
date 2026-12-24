import type { Item, Links, Range, TimeEntry } from "@kavri/core";
import { dayOf } from "./day.js";
import { dateText } from "./format.js";

/** What time links to, and the rules the pages share. Uses no browser API. */
export type Column = "todo" | "doing" | "review" | "done";
export const COLUMNS: Record<Column, string> = { todo: "To do", doing: "In progress", review: "In review", done: "Done" };
export const COLUMN_IDS = Object.keys(COLUMNS) as Column[];

export interface Client {
  id: string;
  name: string;
  contact: string;
  archived: boolean;
}
export interface Project {
  id: string;
  clientId: string | null;
  name: string;
  prefix: string;
  repos: string[];
  /** Time on it is submitted for someone to look over. */
  needsReview: boolean;
  /** Only these people, owners, and admins see it. */
  membersOnly: boolean;
  memberIds: string[];
  /** What an hour is worth, oldest first. Each counts from its moment until the next. Empty for people who may not see it. */
  rates: Rate[];
  archived: boolean;
}
/** A cents of 0 is no rate. */
export interface Rate {
  since: number;
  cents: number;
}
export interface Task {
  id: string;
  key: string;
  projectId: string;
  personId: string | null;
  name: string;
  column: Column;
  /** An issue on GitHub, such as `owner/repo#12`. */
  issue: string | null;
  archived: boolean;
}
export interface WorkType {
  id: string;
  name: string;
  /** Whether time of this kind is worth its project's rate. */
  billable: boolean;
  archived: boolean;
}
export interface Catalog {
  clients: Client[];
  projects: Project[];
  tasks: Task[];
  workTypes: WorkType[];
  people: { id: string; name: string; active: boolean; /** Sees every project. */ manages: boolean }[];
  /** What rates are in, such as USD. */
  currency: string;
}
export const NOTHING: Catalog = { clients: [], projects: [], tasks: [], workTypes: [], people: [], currency: "USD" };

const ROLES: Record<string, string> = { owner: "Owner", admin: "Admin", user: "User" };
export const roleName = (role: string) => ROLES[role] ?? role;

/** Accepted time of one person. */
export interface SharedEntry extends Links, Range {
  id: string;
  personId: string;
  key: string;
}
/** One person's time on one project in one week, given to someone else to look over. */
export interface ProjectReview extends Range {
  personId: string;
  projectId: string;
  /** Its Monday, such as 2026-12-21. */
  week: string;
  status: "submitted" | "reviewed" | "returned";
  note: string;
  submittedAt: number;
  decidedAt: number | null;
  decidedBy: string | null;
  total: number;
}
export interface Plan {
  personId: string;
  projectId: string;
  week: string;
  hours: number;
}
export interface TimeOff {
  id: string;
  personId: string;
  kind: string;
  firstDay: string;
  lastDay: string;
  status: "waiting" | "approved" | "declined";
  decidedBy: string | null;
}
export interface PersonHours {
  id: string;
  name: string;
  weeklyHours: number;
  daysOff: number | null;
}

export const find = <Item extends { id: string }>(list: readonly Item[], id: string | null | undefined) =>
  list.find((item) => item.id === id);
export const nameOf = (list: readonly { id: string; name: string }[], id: string | null | undefined) => find(list, id)?.name ?? "";

/** What can be chosen: everything in use, and whatever is already chosen. */
export const choicesOf = <Item extends { id: string; archived: boolean }>(list: readonly Item[], chosen?: string | null) =>
  list.filter((item) => !item.archived || item.id === chosen);

export function linksOf({ projectId, taskId, workTypeId }: Links): Links {
  return { ...(projectId && { projectId }), ...(taskId && { taskId }), ...(workTypeId && { workTypeId }) };
}

/** What an hour on a project is worth at a moment, in cents. */
export const rateAt = (project: Pick<Project, "rates"> | undefined, at: number): number =>
  project?.rates.filter(({ since }) => since <= at).at(-1)?.cents ?? 0;

/** Links to change on many entries. One that is missing stays as it is, and "" takes it off. */
export type LinkChange = { [Key in keyof Links]?: string };

/** What an entry is for after a change. A task sets the project, and another project takes the task off. */
export function relink(links: Links, change: LinkChange, tasks: readonly Task[]): Links {
  const next = { ...links, ...change };
  const task = find(tasks, next.taskId);
  if (change.taskId && task) next.projectId = task.projectId;
  else if (change.projectId !== undefined && task?.projectId !== change.projectId) next.taskId = "";
  return linksOf(next);
}

/** Links time to a task, or to none. Time takes its task's project, so the two always agree. */
export function withTask(entry: TimeEntry, task: Task | undefined): TimeEntry {
  // Choosing a task is a decision, so it is no longer only recorded time.
  const { taskId: _, automatic: __, ...rest } = entry;
  return task ? { ...rest, taskId: task.id, projectId: task.projectId } : rest;
}

/** The label a timer gets when it is started from a task: the project's repo, if there is just one. */
export const labelFor = (project: Project | undefined) =>
  project?.repos.length === 1 ? project.repos[0]! : (project?.name ?? "Task");

/** Time in a range for each value, the most first. */
export function timeBy<Key>(entries: readonly SharedEntry[], range: Range, keyOf: (entry: SharedEntry) => Key): { key: Key; time: number }[] {
  const times = new Map<Key, number>();
  for (const entry of entries) {
    const time = Math.min(entry.end, range.end) - Math.max(entry.start, range.start);
    if (time > 0) times.set(keyOf(entry), (times.get(keyOf(entry)) ?? 0) + time);
  }
  return [...times].map(([key, time]) => ({ key, time })).sort((a, b) => b.time - a.time);
}
export const timeIn = (entries: readonly SharedEntry[], range: Range) =>
  timeBy(entries, range, () => 0)[0]?.time ?? 0;

// --- Days as text, such as 2026-12-21, which mean the same day in every time zone

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
export function mondayText(date: Date): string {
  return addDays(dateText(date.getTime()), -((date.getDay() + 6) % 7));
}
/** Local midnight to local midnight. */
export const weekRange = (monday: string): Range => ({
  start: dayOf(monday).getTime(),
  end: dayOf(addDays(monday, 7)).getTime(),
});

/** Monday to Friday, both ends included, and only the part inside the limits. */
export function workingDays({ firstDay, lastDay }: Pick<TimeOff, "firstDay" | "lastDay">, from = firstDay, to = lastDay): number {
  let count = 0;
  const last = lastDay < to ? lastDay : to;
  for (let day = firstDay > from ? firstDay : from; day <= last; day = addDays(day, 1)) {
    if (new Date(`${day}T00:00:00Z`).getUTCDay() % 6 !== 0) count++;
  }
  return count;
}

/** Approved working days off that a person has from one day to another. */
export const daysAway = (timeOff: readonly TimeOff[], personId: string, from: string, to: string) =>
  timeOff
    .filter((item) => item.personId === personId && item.status === "approved")
    .reduce((sum, item) => sum + workingDays(item, from, to), 0);

/** Hours a person still has free in a week. Each day off takes a fifth of the week. */
export function freeHours(weeklyHours: number, away: number, planned: number): number {
  return Math.round((weeklyHours * (1 - Math.min(5, away) / 5) - planned) * 10) / 10;
}

export interface WeekRow extends Links {
  id: string;
  days: number[];
  total: number;
}

/** One line for each task and work type in a submitted week. Time counts on the day it starts, like the week itself. */
export function weekRows(entries: readonly SharedEntry[], { start, end }: Range): WeekRow[] {
  const rows = new Map<string, WeekRow>();
  for (const entry of entries) {
    if (entry.start < start || entry.start >= end) continue;
    const id = JSON.stringify([entry.projectId, entry.taskId, entry.workTypeId]);
    const row = rows.get(id) ?? { id, ...linksOf(entry), days: Array<number>(7).fill(0), total: 0 };
    // Clocks change on a Sunday, so every day before it has 24 hours.
    const day = Math.min(6, Math.floor((entry.start - start) / 86_400_000));
    row.days[day]! += entry.end - entry.start;
    row.total += entry.end - entry.start;
    rows.set(id, row);
  }
  return [...rows.values()].sort((a, b) => b.total - a.total);
}

const isIn = (at: number, { start, end }: Range) => at >= start && at < end;

/** The review that this time is part of, or would be once accepted. That time cannot change until it comes back. */
export function reviewOver(item: Pick<Item, "actor" | "projectId" | "start">, reviews: readonly ProjectReview[]): ProjectReview | undefined {
  if (item.actor.type === "agent") return undefined;
  return reviews.find((review) => review.status !== "returned" && review.projectId === item.projectId && isIn(item.start, review));
}

/** What a person can submit in a week: accepted time on projects that ask for review and have none under way. */
export function readyForReview(items: readonly Item[], week: Range, projects: readonly Project[], reviews: readonly ProjectReview[]) {
  const wanted = new Set(projects.filter(({ needsReview }) => needsReview).map(({ id }) => id));
  const own = items.filter(
    (item) =>
      item.actor.type === "person" &&
      item.projectId !== undefined &&
      wanted.has(item.projectId) &&
      isIn(item.start, week) &&
      !reviewOver(item, reviews),
  );
  const accepted = own.filter((item) => item.status === "accepted");
  return {
    projectIds: [...new Set(accepted.map((item) => item.projectId!))],
    time: accepted.reduce((sum, item) => sum + item.end - item.start, 0),
    /** Still to accept or delete, so submitting now would leave it behind. */
    open: own.filter((item) => item.status === "draft").length,
  };
}
