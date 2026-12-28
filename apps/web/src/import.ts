import { sameActor, total, type Item, type Links, type Range, type TimeEntry } from "@kavri/core";
import { dayOf, shiftDay } from "./day.js";
import { dateText } from "./format.js";
import { keyFrom } from "./week.js";
import { linksOf, type Catalog } from "./work.js";

/** Reads time out of a CSV file from Kavri or another time tracker. Uses no browser API. */

/** Splits the text into cells. Cells in quotes can hold separators and new lines. */
export function parseCsv(text: string): string[][] {
  const source = text.replace(/^\ufeff/, "");
  const head = source.split(/\r?\n/, 1)[0]!.replace(/"[^"]*"/g, "");
  const count = (mark: string) => head.split(mark).length;
  const separator = [",", ";", "\t"].reduce((best, mark) => (count(mark) > count(best) ? mark : best));

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endCell = () => {
    row.push(cell.trim());
    cell = "";
  };
  const endRow = () => {
    endCell();
    if (row.some(Boolean)) rows.push(row);
    row = [];
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (source[i + 1] === '"') cell += source[++i];
      else quoted = false;
    } else if (char === '"' && !cell.trim()) {
      cell = "";
      quoted = true;
    } else if (char === separator) endCell();
    else if (char === "\n") endRow();
    else cell += char;
  }
  endRow();
  return rows;
}

/** Column names that Kavri, Harvest, Toggl, and Clockify use, the best first. Case, spaces, and signs do not matter. */
const COLUMNS = {
  date: ["date", "startdate", "day"],
  start: ["start", "starttime", "startedat"],
  endDate: ["enddate"],
  end: ["end", "endtime", "endedat", "stop"],
  hours: ["hours", "durationdecimal", "duration", "durationh"],
  label: ["repoorlabel", "label", "repo"],
  branch: ["branch"],
  note: ["description", "notes", "note"],
  client: ["client", "clientname"],
  project: ["project", "projectname"],
  task: ["task", "taskname"],
  work: ["worktype"],
  status: ["status"],
  who: ["who", "email", "user", "member"],
  firstName: ["firstname"],
  lastName: ["lastname"],
} as const;
type Column = keyof typeof COLUMNS;

export interface Row {
  cells: Partial<Record<Column, string>>;
  /** Whose time it is, as the file says. Empty if it does not. */
  who: string;
  /** Tells this line apart from any other, also in a later file. */
  id: string;
}
export type DateOrder = "mdy" | "dmy";
export interface CsvFile {
  rows: Row[];
  /** Everyone in the file. */
  people: string[];
  /** Set when dates such as 03/04/2026 can be read either way. */
  unclear: boolean;
  order: DateOrder;
}

/** Undefined if the file has no dates, or nothing to tell how long anything took. */
export function readCsv(text: string): CsvFile | undefined {
  const [head = [], ...lines] = parseCsv(text);
  const names = head.map((name) => name.toLowerCase().replace(/[^a-z]/g, ""));
  const places = new Map(
    (Object.keys(COLUMNS) as Column[]).flatMap((column) => {
      const place = COLUMNS[column].map((name) => names.indexOf(name)).find((index) => index >= 0);
      return place === undefined ? [] : [[column, place] as const];
    }),
  );
  if (!(places.has("date") || places.has("start")) || !(places.has("hours") || places.has("end"))) return undefined;

  const seen = new Map<string, number>();
  const rows = lines.map((line): Row => {
    const cells: Row["cells"] = {};
    // Kavri puts a quote in front of anything a spreadsheet could run.
    for (const [column, place] of places) cells[column] = (line[place] ?? "").replace(/^'(?=[=+\-@])/, "");
    const text = JSON.stringify(line);
    const times = seen.get(text) ?? 0;
    seen.set(text, times + 1);
    return { cells, who: cells.who || [cells.firstName, cells.lastName].filter(Boolean).join(" "), id: `${text}${times}` };
  });

  const pairs = rows.flatMap(({ cells }) => {
    const found = /^(\d{1,2})[/-](\d{1,2})[/-]\d{2,4}/.exec(cells.date || cells.start || "");
    return found ? [[Number(found[1]), Number(found[2])] as const] : [];
  });
  const dayFirst = pairs.some(([first]) => first > 12);
  const monthFirst = pairs.some(([, second]) => second > 12);
  return {
    rows,
    // Kavri's own file calls the person "Me", and the others are agents, also when the person is not in it.
    people: names.includes("repoorlabel") && names.includes("who") ? ["Me"] : [...new Set(rows.map(({ who }) => who).filter(Boolean))],
    unclear: pairs.length > 0 && !dayFirst && !monthFirst,
    order: dayFirst ? "dmy" : "mdy",
  };
}

/** Local midnight at the start of the day. */
function readDate(text: string, order: DateOrder): Date | undefined {
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
  const short = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})\b/.exec(text);
  let parts: [year: number, month: number, day: number];
  if (iso) parts = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (short) {
    const [first, second, year] = [Number(short[1]), Number(short[3]), Number(short[4])];
    // Dots are only used with the day first.
    const [day, month] = order === "dmy" || short[2] === "." ? [first, second] : [second, first];
    parts = [year < 100 ? 2000 + year : year, month, day];
  } else if (/[a-z]{3}/i.test(text) && !Number.isNaN(Date.parse(text))) {
    const date = new Date(text);
    parts = [date.getFullYear(), date.getMonth() + 1, date.getDate()];
  } else return undefined;
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  // February 30 would become March 2, and a wrong year is a misread date.
  return date.getMonth() === parts[1] - 1 && date.getDate() === parts[2] && parts[0] >= 2000 ? date : undefined;
}

function readTime(text: string): [hour: number, minute: number, second: number] | undefined {
  const found = /(?:^|[T ])(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?(?:\.\d+)?\s*([ap])?\.?(?:m\b\.?)?\s*$/i.exec(text);
  if (!found || (found[2] === undefined && !found[4])) return undefined;
  const [hour, minute, second] = [Number(found[1]), Number(found[2] ?? 0), Number(found[3] ?? 0)];
  const half = found[4]?.toLowerCase();
  if (half ? hour < 1 || hour > 12 : hour > 23) return undefined;
  if (minute > 59 || second > 59) return undefined;
  return [half ? (hour % 12) + (half === "p" ? 12 : 0) : hour, minute, second];
}

/** Reads 1.5, 1,5, 1:30, 01:30:00, and 1h 30m. */
export function readLength(text: string): number | undefined {
  const clock = /^(\d+):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (clock) return ((Number(clock[1]) * 60 + Number(clock[2])) * 60 + Number(clock[3] ?? 0)) * 1000;
  const words = /^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?$/i.exec(text);
  if (text && words) return (Number(words[1] ?? 0) * 60 + Number(words[2] ?? 0)) * 60_000;
  const hours = /^\d+(?:[.,]\d+)?$/.test(text) ? Number(text.replace(",", ".")) : NaN;
  return Number.isNaN(hours) ? undefined : Math.round(hours * 3600) * 1000;
}

/** When a line was, or just its day and length if the file has no times. */
function whenOf({ cells }: Row, order: DateOrder): Range | { day: Date; length: number } | undefined {
  const moment = (dayText: string | undefined, timeText: string | undefined, or?: Date): number | undefined => {
    if (!timeText) return undefined;
    // A time with a zone, such as 2026-12-21T09:00:00Z, says exactly when it was.
    if (/^\d{4}-\d{2}-\d{2}[T ][\d:.]+(Z|[+-]\d{2}:?\d{2})$/.test(timeText)) return Date.parse(timeText.replace(" ", "T"));
    const day = readDate(timeText, order) ?? (dayText ? readDate(dayText, order) : or);
    const time = readTime(timeText);
    return day && time && new Date(day.getFullYear(), day.getMonth(), day.getDate(), ...time).getTime();
  };
  const length = readLength(cells.hours ?? "");
  const start = moment(cells.date, cells.start);
  if (start !== undefined) {
    let end = moment(cells.endDate, cells.end, new Date(start)) ?? (length === undefined ? undefined : start + length);
    // Without a day of its own, an end before the start is on the next day.
    // So is one at the same time, when the line says it took the whole day.
    const wholeDay = end === start && length !== undefined && length >= 23 * 3_600_000;
    if (end !== undefined && (end < start || wholeDay) && !cells.endDate) end = new Date(end).setDate(new Date(end).getDate() + 1);
    // In the hour that clocks repeat in autumn, a later time can look earlier. The length then tells.
    if (end !== undefined && length !== undefined && !cells.endDate && end - start - length >= 22 * 3_600_000) end = start + length;
    return end === undefined ? undefined : { start, end };
  }
  const day = cells.date ? readDate(cells.date, order) : undefined;
  return day && length !== undefined ? { day, length } : undefined;
}

/** The days a file covers, to load what is there already. */
export function spanOf(file: CsvFile, order: DateOrder): Range | undefined {
  const days = file.rows.flatMap((row) => {
    const when = whenOf(row, order);
    return !when ? [] : "day" in when ? [when.day.getTime()] : [when.start, when.end];
  });
  if (days.length === 0) return undefined;
  const [first, last] = days.reduce(([low, high], at) => [Math.min(low, at), Math.max(high, at)], [Infinity, -Infinity]);
  return { start: dayOf(dateText(first!)).getTime(), end: shiftDay(new Date(last!), 1).getTime() };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function projectFor({ client = "", project = "" }: Row["cells"], { clients, projects }: Catalog) {
  if (!project) return undefined;
  const named = projects.filter(({ name }) => same(name, project));
  const clientOf = (id: string | null) => clients.find((one) => one.id === id)?.name ?? "";
  // Another client's project of the same name is another project.
  const [only, ...more] = named;
  return named.find(({ clientId }) => same(clientOf(clientId), client)) ?? (only && more.length === 0 && (!client || !only.clientId) ? only : undefined);
}

function linksFor(cells: Row["cells"], catalog: Catalog): Links {
  const { task = "", work = "" } = cells;
  const project = projectFor(cells, catalog);
  const found = task
    ? catalog.tasks.find(({ key }) => same(key, task.split(" ", 1)[0]!)) ??
      catalog.tasks.find(({ name, projectId }) => projectId === project?.id && same(name, task))
    : undefined;
  // What Harvest calls a task, such as Design, is a work type here.
  const workType = catalog.workTypes.find(({ name }) => same(name, work || task));
  return linksOf({
    ...(found ? { taskId: found.id, projectId: found.projectId } : project && { projectId: project.id }),
    ...(workType && !found && { workTypeId: workType.id }),
    ...(workType && work && { workTypeId: workType.id }),
  });
}

function labelFor({ label = "", note = "", project = "", client = "", task = "" }: Row["cells"], known: readonly string[]): string {
  // Links can hold passwords and other secrets.
  const line = note.replace(/\S+:\/\/\S+/g, "").trim().split(/\r?\n/, 1)[0]!.trim();
  const text = (label && keyFrom(label, known)) || line || project || client || task || "Imported time";
  return text.slice(0, 200);
}

export type SkipReason = "unread" | "empty" | "future" | "waiting" | "known" | "overlap" | "full";
export interface ImportPlan {
  entries: TimeEntry[];
  skipped: Partial<Record<SkipReason, number>>;
  /** How many had a day but no times, so they were given some. */
  placed: number;
  /** Recorded time that is not an entry yet, which these replace. */
  covered: number;
  /** Projects in the file that are not here, with their clients. */
  missing: { client: string; project: string }[];
}

const START_HOUR = 9;
const MAX_LENGTH = 31 * 86_400_000;

/**
 * Works out what a file would add. Nothing that is already there changes, apart from recorded time that is
 * not an entry yet. Time that was accepted by itself is one, so a file can never write over what was recorded.
 */
export function planImport(
  file: CsvFile,
  options: {
    order: DateOrder;
    /** Whose lines to take. Empty when the file is about one person. */
    who: string;
    existing: readonly Item[];
    catalog: Catalog;
    known: readonly string[];
    /** Goes into each ID, so two people can import the same file. */
    personId: string;
    now: number;
    timeZone: string;
  },
): ImportPlan {
  const { order, who, existing, catalog, known, now } = options;
  const actor = { type: "person" as const };
  const mine = existing.filter((item) => sameActor(item.actor, actor));
  const recorded = mine.filter((item) => item.status === "draft");
  const taken: Range[] = mine.filter((item) => item.status !== "draft");
  const ids = new Set(mine.map((item) => item.id));
  const skipped: ImportPlan["skipped"] = {};
  const skip = (reason: SkipReason) => void (skipped[reason] = (skipped[reason] ?? 0) + 1);
  const overlapping = (range: Range, list: readonly Range[]) => list.find((one) => one.start < range.end && one.end > range.start);

  const entries: TimeEntry[] = [];
  const missing = new Map<string, { client: string; project: string }>();
  const save = (row: Row, { start, end }: Range) => {
    const { cells } = row;
    const { client = "", project = "", branch } = cells;
    if (project && !projectFor(cells, catalog)) missing.set(JSON.stringify([client.toLowerCase(), project.toLowerCase()]), { client, project });
    taken.push({ start, end });
    entries.push({
      id: idOf(options.personId, row),
      status: "accepted",
      actor,
      context: { key: labelFor(cells, known), ...(branch && { branch: branch.slice(0, 500) }) },
      start,
      end,
      timeZone: options.timeZone,
      ...linksFor(cells, catalog),
      // It was not recorded here, like time added by hand.
      corrected: true,
    });
  };

  const unplaced: { row: Row; day: Date; length: number }[] = [];
  for (const row of file.rows) {
    if (who && row.who !== who) continue;
    if (/^to accept$/i.test(row.cells.status ?? "")) {
      skip("waiting");
      continue;
    }
    const when = whenOf(row, order);
    if (!when) skip("unread");
    else if (ids.has(idOf(options.personId, row))) skip("known");
    else if ("day" in when) {
      if (when.length <= 0) skip("empty");
      else unplaced.push({ row, ...when });
    } else if (when.end <= when.start) skip("empty");
    else if (when.end - when.start > MAX_LENGTH) skip("unread");
    else if (when.end > now) skip("future");
    else if (overlapping(when, taken)) skip("overlap");
    else save(row, when);
  }

  // Lines without times go one after another, around everything that is there.
  let placed = 0;
  for (const { row, day, length } of unplaced) {
    const last = Math.min(shiftDay(day, 1).getTime(), now);
    if (day.getTime() > now) {
      skip("future");
      continue;
    }
    const busy = [...taken, ...recorded];
    const from = (at: number): Range | undefined => {
      for (;;) {
        const spot = { start: at, end: at + length };
        if (spot.end > last) return undefined;
        const block = overlapping(spot, busy);
        if (!block) return spot;
        at = block.end;
      }
    };
    const spot = from(new Date(day.getFullYear(), day.getMonth(), day.getDate(), START_HOUR).getTime()) ?? from(day.getTime());
    if (!spot) {
      skip("full");
      continue;
    }
    placed++;
    save(row, spot);
  }

  return {
    entries: entries.sort((a, b) => a.start - b.start),
    skipped,
    placed,
    covered: entries.reduce((sum, entry) => sum + total(recorded, entry), 0),
    missing: [...missing.values()],
  };
}

/** The same line always gets the same ID, so importing a file twice adds nothing. */
function idOf(personId: string, row: Row): string {
  const text = `${personId}\n${row.id}`;
  return `csv-${[1, 2].map((seed) => hash(text, seed).toString(16).padStart(14, "0")).join("")}`;
}

/** cyrb53, a small public domain hash. Browsers only offer their own on HTTPS. */
function hash(text: string, seed: number): number {
  let a = 0xdeadbeef ^ seed;
  let b = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}
