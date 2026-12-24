import { dayRange, formatDuration, shortKey, type Commit, type Item, type Note, type Range, type Review } from "@tymora/core";
import { shiftDay } from "./day.js";
import { dateText, fullDate, shortDay } from "./format.js";
import { weekOf } from "./week.js";
import { find, nameOf, type Catalog } from "./work.js";

export type PeriodKind = "week" | "month" | "quarter" | "year";
export const PERIODS: Record<PeriodKind, string> = { week: "Week", month: "Month", quarter: "Quarter", year: "Year" };
const MONTHS = { month: 1, quarter: 3, year: 12 };

/** The week, month, quarter, or year a date is in, or one some steps away. */
export function periodOf(kind: PeriodKind, date: Date, steps = 0): Range {
  if (kind === "week") {
    const days = weekOf(shiftDay(date, steps * 7));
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

/** Splits time at midnight and drops what is outside the range, so every total adds up. */
export function partsOf(items: readonly Item[], range: Range): Part[] {
  const parts: Part[] = [];
  for (const item of items) {
    if (item.status === "deleted") continue;
    const end = Math.min(item.end, range.end);
    for (let start = Math.max(item.start, range.start); start < end;) {
      const day = dayRange(new Date(start));
      parts.push({ item, day: day.start, start, end: Math.min(end, day.end) });
      start = day.end;
    }
  }
  return parts.sort((a, b) => a.start - b.start || a.end - b.end);
}

export interface Sum {
  accepted: number;
  toReview: number;
  total: number;
}

export function sumOf(parts: readonly Part[]): Sum {
  const sum = { accepted: 0, toReview: 0, total: 0 };
  for (const { item, start, end } of parts) {
    sum[item.status === "accepted" ? "accepted" : "toReview"] += end - start;
    sum.total += end - start;
  }
  return sum;
}

export interface ReportRow extends Sum {
  id: string;
  key: string;
  branch?: string;
  /** The page of what it is about. */
  to?: string;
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
      return { id, key: key || NONE[by], ...(id && to && { to }), ...sumOf(group) };
    })
    .sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
}

/** Time for each repo or label, or each branch of one, the most first. */
export function rowsOf(parts: readonly Part[], by: "key" | "branch"): ReportRow[] {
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
      return { id, key, ...(by === "branch" && branch ? { branch } : {}), ...sumOf(group) };
    })
    .sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
}

export function daysOf(parts: readonly Part[]): { day: number; parts: Part[] }[] {
  const days = new Map<number, Part[]>();
  for (const part of parts) days.set(part.day, [...(days.get(part.day) ?? []), part]);
  return [...days].sort(([a], [b]) => a - b).map(([day, list]) => ({ day, parts: list }));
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
  const lines = parts.map(({ item, day, start, end }) => [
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
    item.status === "accepted" ? "Accepted" : "To accept",
    item.actor.type === "agent" ? item.actor.id : "Me",
  ]);
  return [["Date", "Start", "End", "Hours", "Repo or label", "Branch", "Client", "Project", "Task", "Work type", "Status", "Who"], ...lines]
    .map((line) => line.map(cell).join(","))
    .join("\r\n");
}
