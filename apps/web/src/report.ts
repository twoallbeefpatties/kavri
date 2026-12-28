import { dayRange, formatDuration, isWaiting, shortKey, type Commit, type Item, type Links, type Note, type Range, type Review } from "@kavri/core";
import { shiftDay } from "./day.js";
import { dateText, fullDate, shortDay } from "./format.js";
import { weekOf } from "./week.js";
import { find, linksOf, nameOf, NOTHING, rateAt, type Catalog, type SharedEntry } from "./work.js";

export type PeriodKind = "week" | "month" | "quarter" | "year";
export const PERIODS: Record<PeriodKind, string> = { week: "Week", month: "Month", quarter: "Quarter", year: "Year" };
const MONTHS = { month: 1, quarter: 3, year: 12 };

/** The week, month, quarter, or year a date is in, or one some steps away. */
export function periodOf(kind: PeriodKind, date: Date, firstDay: number, steps = 0): Range {
  if (kind === "week") {
    const days = weekOf(shiftDay(date, steps * 7), firstDay);
    return { start: days[0]!.start, end: days[6]!.end };
  }
  const size = MONTHS[kind];
  const first = Math.floor(date.getMonth() / size) * size + steps * size;
  return {
    start: new Date(date.getFullYear(), first, 1).getTime(),
    end: new Date(date.getFullYear(), first + size, 1).getTime(),
  };
}

/** The server answers for about three months at a time. */
const CHUNK_DAYS = 90;

export function chunksOf({ start, end }: Range): Range[] {
  const chunks: Range[] = [];
  for (let from = start; from < end;) {
    const to = Math.min(end, shiftDay(new Date(from), CHUNK_DAYS).getTime());
    chunks.push({ start: from, end: to });
    from = to;
  }
  return chunks;
}

/** Joins answers for neighboring ranges. Time that crosses an edge comes back in both. */
export function joinReviews(reviews: readonly Review[]): Review {
  const once = <T extends { id: string }>(lists: T[][]) => [
    ...new Map(lists.flat().map((item) => [item.id, item])).values(),
  ];
  return {
    drafts: once(reviews.map((review) => review.drafts)),
    entries: once(reviews.map((review) => review.entries)),
    running: once(reviews.map((review) => review.running)),
    notes: once(reviews.map((review) => review.notes)),
    commits: once(reviews.map((review) => review.commits)),
    rejected: reviews.reduce((sum, review) => sum + review.rejected, 0),
  };
}

/** The part of an item on one day. */
export interface Part extends Range {
  item: Item;
  /** Midnight at the start of the day. */
  day: number;
}

/** Cuts time at midnight and drops what is outside the range. */
function daysIn(time: Range, range: Range): (Range & { day: number })[] {
  const pieces = [];
  const end = Math.min(time.end, range.end);
  for (let start = Math.max(time.start, range.start); start < end;) {
    const day = dayRange(new Date(start));
    pieces.push({ day: day.start, start, end: Math.min(end, day.end) });
    start = day.end;
  }
  return pieces;
}
const byStart = (a: Range, b: Range) => a.start - b.start || a.end - b.end;

/** Time split at midnight and kept inside the range, so every total adds up. */
export const partsOf = (items: readonly Item[], range: Range): Part[] =>
  items
    .filter((item) => item.status !== "deleted")
    .flatMap((item) => daysIn(item, range).map((piece) => ({ item, ...piece })))
    .sort(byStart);

/** One line under a number, for the part of an entry on one day. */
export interface Listed extends Links, Range {
  id: string;
  day: number;
  key: string;
  branch?: string;
  agent?: string;
  toAccept?: boolean;
  /** Whether it is an entry yet. Until then nothing can be changed on it here. */
  saved?: boolean;
  /** Whose it is, when a page can hold time of several people. */
  personId?: string;
}

export const listedOf = (parts: readonly Part[]): Listed[] =>
  parts.map(({ item, day, start, end }) => ({
    id: item.id,
    day,
    start,
    end,
    key: item.context.key,
    ...(item.context.branch && { branch: item.context.branch }),
    ...(item.actor.type === "agent" && { agent: item.actor.id }),
    ...(isWaiting(item) && { toAccept: true }),
    ...(item.status !== "draft" && { saved: true }),
    ...linksOf(item),
  }));

export const listedIn = (entries: readonly SharedEntry[], range: Range): Listed[] =>
  entries
    .flatMap((entry) => daysIn(entry, range).map((piece) => ({ id: entry.id, key: entry.key, personId: entry.personId, ...linksOf(entry), ...piece })))
    .sort(byStart);

/** What an entry says besides its time. */
export const FACTS = ["personId", "key", "branch", "agent", "projectId", "taskId", "workTypeId", "toAccept"] as const;
export type Fact = (typeof FACTS)[number];

/** What all of these have in common, so a list can say it once. A lone entry shares nothing. */
export const sharedBy = (entries: readonly Listed[]): Fact[] =>
  entries.length < 2 ? [] : FACTS.filter((fact) => entries.every((entry) => entry[fact] === entries[0]![fact]));

export interface Stretch {
  entries: Listed[];
  day: number;
  start: number;
  end: number;
  /** The time of its entries, not from its start to its end, so it adds up to the same total. */
  time: number;
}

/** Breaks shorter than this do not show in times without seconds. */
const TOUCHING_MS = 60_000;

/** Entries on one day that follow each other and say the same, read as one. With `join` off, each stands alone. */
export function stretchesOf(entries: readonly Listed[], join = true): Stretch[] {
  const stretches: Stretch[] = [];
  for (const entry of entries) {
    const last = stretches.at(-1);
    const before = last?.entries.at(-1);
    const gap = before ? entry.start - before.end : 0;
    if (join && last && before && entry.day === last.day && gap >= 0 && gap < TOUCHING_MS && FACTS.every((fact) => entry[fact] === before[fact])) {
      last.entries.push(entry);
      last.end = entry.end;
      last.time += entry.end - entry.start;
    } else {
      stretches.push({ entries: [entry], day: entry.day, start: entry.start, end: entry.end, time: entry.end - entry.start });
    }
  }
  return stretches;
}

export interface Sum {
  accepted: number;
  toReview: number;
  total: number;
  /** What it is worth, in cents, which can be a part of one. */
  amount: number;
}

/** What an hour of it is worth, in cents. Agents' time is worth nothing, and neither is time still to accept. */
export function rateOf({ item, start }: Part, catalog: Catalog): number {
  if (item.actor.type === "agent" || isWaiting(item) || find(catalog.workTypes, item.workTypeId)?.billable === false) return 0;
  return rateAt(find(catalog.projects, item.projectId), start);
}
export const amountOf = (part: Part, catalog: Catalog) => ((part.end - part.start) / 3_600_000) * rateOf(part, catalog);

export function sumOf(parts: readonly Part[], catalog = NOTHING): Sum {
  const sum = { accepted: 0, toReview: 0, total: 0, amount: 0 };
  for (const part of parts) {
    const time = part.end - part.start;
    sum[isWaiting(part.item) ? "toReview" : "accepted"] += time;
    sum.total += time;
    sum.amount += amountOf(part, catalog);
  }
  return sum;
}

/** What to look for in a list of entries. "" is anything, and NO_LINK is time without one. */
export interface Filter {
  text: string;
  projectId: string;
  workTypeId: string;
}
export const NO_LINK = "none";
export const NO_FILTER: Filter = { text: "", projectId: "", workTypeId: "" };

/** Every word has to be somewhere in the label, branch, client, project, task, or work type. */
export function filterParts(parts: readonly Part[], { text, projectId, workTypeId }: Filter, catalog: Catalog): Part[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (wanted: string, id: string | undefined) => !wanted || (wanted === NO_LINK ? id === undefined : id === wanted);
  return parts.filter(({ item }) => {
    if (!fits(projectId, item.projectId) || !fits(workTypeId, item.workTypeId)) return false;
    const task = find(catalog.tasks, item.taskId);
    const all = [
      item.context.key, item.context.branch, nameOf(catalog.clients, clientIdOf(item, catalog)), nameOf(catalog.projects, item.projectId),
      task?.key, task?.name, nameOf(catalog.workTypes, item.workTypeId),
    ].join("\n").toLowerCase();
    return words.every((word) => all.includes(word));
  });
}

export interface ReportRow extends Sum {
  id: string;
  key: string;
  branch?: string;
  /** The page of what it is about. */
  to?: string;
  /** What the numbers are made of. */
  parts: readonly Part[];
}

export type LinkKind = "client" | "project" | "task" | "work";
const NONE: Record<LinkKind, string> = { client: "No client", project: "No project", task: "No task", work: "No work type" };

const clientIdOf = (item: Item, catalog: Catalog) => find(catalog.projects, item.projectId)?.clientId ?? undefined;

/** Time for each client, project, task, or work type. Time to accept goes by what it is probably for. */
export function linkRowsOf(parts: readonly Part[], by: LinkKind, catalog: Catalog): ReportRow[] {
  const describe: Record<LinkKind, (item: Item) => { id: string | undefined; key: string; to?: string }> = {
    client: (item) => {
      const id = clientIdOf(item, catalog);
      return { id, key: nameOf(catalog.clients, id), to: `clients/${id}` };
    },
    project: ({ projectId: id }) => ({ id, key: nameOf(catalog.projects, id), to: `projects/${id}` }),
    task: ({ taskId: id }) => {
      const task = find(catalog.tasks, id);
      return { id, key: task ? `${task.key} ${task.name}` : "", to: `tasks/${task?.key}` };
    },
    work: ({ workTypeId: id }) => ({ id, key: nameOf(catalog.workTypes, id) }),
  };
  const groups = new Map<string, Part[]>();
  for (const part of parts) {
    const id = describe[by](part.item).id ?? "";
    groups.set(id, [...(groups.get(id) ?? []), part]);
  }
  return [...groups]
    .map(([id, group]) => {
      const { key, to } = describe[by](group[0]!.item);
      return { id, key: key || NONE[by], ...(id && to && { to }), parts: group, ...sumOf(group, catalog) };
    })
    .sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
}

/** Time for each repo or label, or each branch of one, the most first. */
export function rowsOf(parts: readonly Part[], by: "key" | "branch", catalog = NOTHING): ReportRow[] {
  const groups = new Map<string, Part[]>();
  for (const part of parts) {
    const { key, branch } = part.item.context;
    const id = JSON.stringify(by === "key" ? [key] : [key, branch ?? null]);
    const group = groups.get(id);
    if (group) group.push(part);
    else groups.set(id, [part]);
  }
  return [...groups]
    .map(([id, group]) => {
      const { key, branch } = group[0]!.item.context;
      return { id, key, ...(by === "branch" && branch ? { branch } : {}), parts: group, ...sumOf(group, catalog) };
    })
    .sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
}

export function daysOf(parts: readonly Part[]): { day: number; parts: Part[] }[] {
  const days = new Map<number, Part[]>();
  for (const part of parts) days.set(part.day, [...(days.get(part.day) ?? []), part]);
  return [...days].sort(([a], [b]) => a - b).map(([day, list]) => ({ day, parts: list }));
}

/** The total of a range, and the two projects that took the most. Time without a project goes by its repo or label. */
export function headlineOf(parts: readonly Part[], catalog: Catalog): { total: number; days: number; most: { name: string; time: number }[] } {
  const times = new Map<string, number>();
  for (const { item, start, end } of parts) {
    const name = nameOf(catalog.projects, item.projectId) || shortKey(item.context.key);
    times.set(name, (times.get(name) ?? 0) + end - start);
  }
  const most = [...times].map(([name, time]) => ({ name, time })).sort((a, b) => b.time - a.time).slice(0, 2);
  return { total: sumOf(parts).total, days: daysOf(parts).length, most };
}

/** More commits than this say less, not more. */
const SHOW_COMMITS = 10;

/** A few lines of plain text about the time in a range, to send to someone or keep. */
export function summaryOf(
  parts: readonly Part[],
  { start, end }: Range,
  catalog: Catalog,
  { notes, commits }: { notes: readonly Note[]; commits: readonly Commit[] },
): string {
  const sum = sumOf(parts);
  const days = daysOf(parts).length;
  const groups = new Map<string, { parts: Part[]; commits: Commit[] }>();
  const groupOf = (id: string) => groups.get(id) ?? groups.set(id, { parts: [], commits: [] }).get(id)!;
  const idOf = (projectId: string | undefined, key: string) => projectId ?? `label ${key}`;
  for (const part of parts) groupOf(idOf(part.item.projectId, part.item.context.key)).parts.push(part);

  for (const commit of commits) {
    const { key } = commit.context;
    // The time it was made in says what it was for. Outside of that, its repo does.
    const during = parts.find(({ item, start, end }) => item.context.key === key && commit.at >= start && commit.at <= end);
    const projectId = during ? during.item.projectId : catalog.projects.find(({ repos }) => repos.includes(key))?.id;
    groupOf(idOf(projectId, key)).commits.push(commit);
  }

  const blocks = [...groups]
    .map(([id, group]) => ({ id, ...group, time: sumOf(group.parts).total }))
    .sort((a, b) => b.time - a.time)
    .map(({ id, parts, commits, time }) => {
      const project = find(catalog.projects, id);
      const client = nameOf(catalog.clients, project?.clientId);
      const label = parts[0]?.item.context.key ?? commits[0]!.context.key;
      const name = project ? `${project.name}${client && ` (${client})`}` : shortKey(label);
      const rows = project
        ? linkRowsOf(parts, "task", catalog).map((row) => ({ ...row, name: row.id ? row.key : "Other work" }))
        : rowsOf(parts, "branch").map((row) => ({ ...row, name: row.branch ?? "No branch" }));
      const plain = rows.length === 1 && (project ? !rows[0]!.id : !rows[0]!.branch);
      const shown = commits.slice(0, SHOW_COMMITS);
      return [
        time > 0 ? `${name}: ${formatDuration(time)}` : `${name}: commits only`,
        ...(plain ? [] : rows.map((row) => `- ${row.name}: ${formatDuration(row.total)}`)),
        ...shown.map(({ subject }) => `- Commit: ${subject}`),
        ...(commits.length > shown.length ? [`- And ${commits.length - shown.length} more ${commits.length - shown.length === 1 ? "commit" : "commits"}`] : []),
      ].join("\n");
    });

  const first = [
    fullDate.formatRange(start, shiftDay(new Date(end), -1).getTime()),
    `${formatDuration(sum.total)} on ${days} ${days === 1 ? "day" : "days"}.${sum.toReview > 0 ? ` ${formatDuration(sum.toReview)} of it is still to accept.` : ""}`,
  ].join("\n");
  const noted = notes.length > 0 ? [["Notes", ...notes.map((note) => `- ${shortDay(note.at)}: ${note.text.replace(/\s+/g, " ")}`)].join("\n")] : [];
  return [first, ...blocks, ...noted].join("\n\n");
}

const two = (value: number) => String(value).padStart(2, "0");
const timeText = (at: number) => `${two(new Date(at).getHours())}:${two(new Date(at).getMinutes())}`;

function cell(value: string): string {
  // A spreadsheet would run a branch name that starts like a formula.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** One line for each stretch of time, for a spreadsheet. */
export function csvOf(parts: readonly Part[], catalog: Catalog): string {
  const lineOf = ({ item, day, start, end }: Part) => [
    dateText(day),
    timeText(start),
    timeText(end),
    ((end - start) / 3_600_000).toFixed(2),
    shortKey(item.context.key),
    item.context.branch ?? "",
    nameOf(catalog.clients, clientIdOf(item, catalog)),
    nameOf(catalog.projects, item.projectId),
    find(catalog.tasks, item.taskId)?.key ?? "",
    nameOf(catalog.workTypes, item.workTypeId),
    isWaiting(item) ? "To accept" : "Accepted",
    item.actor.type === "agent" ? item.actor.id : "Me",
  ];
  // Most people have no rates, so their file stays as it was.
  const paid = parts.some((part) => rateOf(part, catalog) > 0);
  const lines = parts.map((part) => [...lineOf(part), ...(paid ? [(rateOf(part, catalog) / 100).toFixed(2), (amountOf(part, catalog) / 100).toFixed(2), catalog.currency] : [])]);
  const head = ["Date", "Start", "End", "Hours", "Repo or label", "Branch", "Client", "Project", "Task", "Work type", "Status", "Who"];
  return [[...head, ...(paid ? ["Hourly rate", "Amount", "Currency"] : [])], ...lines]
    .map((line) => line.map(cell).join(","))
    .join("\r\n");
}
