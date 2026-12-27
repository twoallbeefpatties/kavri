import type { DatabaseSync, SQLInputValue } from "node:sqlite";

export const AREAS = ["people", "account", "devices", "work", "tasks", "review", "plans", "server"] as const;
export type Area = (typeof AREAS)[number];

/** One field that is different now. Without `from` and `to`, only that it changed, such as for an email. */
export interface FieldChange {
  field: string;
  from?: string;
  to?: string;
}

export interface AuditEvent {
  id: number;
  at: number;
  /** Null for the command line, and for someone who could not sign in. */
  byId: string | null;
  byName: string;
  via: "web" | "command";
  area: Area;
  action: string;
  /** Whose account it is about, if it is about one. */
  personId: string | null;
  /** The name of whatever was changed, as it was then. */
  about: string;
  detail: string;
  changes: FieldChange[];
}

export interface NewEvent {
  /** Who did it. Left out for the command line, and for a sign-in that failed. */
  by?: string;
  via?: "web" | "command";
  area: Area;
  action: string;
  person?: { id: string; name: string };
  about?: string;
  detail?: string;
  changes?: readonly FieldChange[];
}

export interface AuditFilter {
  from?: number;
  to?: number;
  /** Whoever did it, or whose account it is about. */
  person?: string;
  /** Only whose account it is about. */
  about?: string;
  area?: Area;
  text?: string;
}

/**
 * Who changed what. Rows are only ever added: the database refuses to change or delete one. It holds names as they
 * were, so it still reads right after something is deleted. Owners and admins read all of it, so it must never hold
 * anyone's time, or an email, link, code, or token.
 */
export class Audit {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  add({ by, via = "web", area, action, person, about, detail = "", changes = [] }: NewEvent, now: number) {
    const name = by === undefined ? "" : String(this.#db.prepare("SELECT name FROM users WHERE id = ?").get(by)?.name ?? "");
    this.#db
      .prepare("INSERT INTO audit_log (at, by_id, by_name, via, area, action, person_id, about, detail, changes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(now, by ?? null, name, via, area, action, person?.id ?? null, about ?? person?.name ?? "", detail, JSON.stringify(changes));
  }

  /** The newest first. `before` is the ID of the last one already seen. */
  list({ from, to, person, about, area, text }: AuditFilter, limit: number, before?: number): AuditEvent[] {
    const where: string[] = [];
    const values: SQLInputValue[] = [];
    const only = (sql: string, ...more: SQLInputValue[]) => {
      where.push(sql);
      values.push(...more);
    };
    if (from !== undefined) only("at >= ?", from);
    if (to !== undefined) only("at < ?", to);
    if (person !== undefined) only("(by_id = ? OR person_id = ?)", person, person);
    if (about !== undefined) only("person_id = ?", about);
    if (area !== undefined) only("area = ?", area);
    if (before !== undefined) only("id < ?", before);
    for (const word of text?.split(/\s+/).filter(Boolean) ?? []) {
      only("instr(lower(by_name || ' ' || about || ' ' || replace(action, '_', ' ') || ' ' || detail || ' ' || changes), lower(?)) > 0", word);
    }
    return this.#db
      .prepare(`SELECT * FROM audit_log ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`)
      .all(...values, limit)
      .map((row) => ({
        id: Number(row.id),
        at: Number(row.at),
        byId: row.by_id === null ? null : String(row.by_id),
        byName: String(row.by_name),
        via: row.via as AuditEvent["via"],
        area: row.area as Area,
        action: String(row.action),
        personId: row.person_id === null ? null : String(row.person_id),
        about: String(row.about),
        detail: String(row.detail),
        changes: JSON.parse(String(row.changes)) as FieldChange[],
      }));
  }
}

/** Fields that can hold an email, so the log says only that they changed. */
const UNSAID = new Set(["contact", "email"]);

/** What is different between two states. Something new has no state before it, and says only what is set. */
export function changesBetween(before: Record<string, string>, after: Record<string, string>): FieldChange[] {
  return Object.keys(after).flatMap((field) => {
    const [from, to] = [before[field] ?? "", after[field]!];
    if (from === to || (!(field in before) && to === "no")) return [];
    return [UNSAID.has(field) ? { field } : { field, from, to }];
  });
}

function cell(value: string): string {
  // A spreadsheet would run a name that starts like a formula.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

const changeText = ({ field, from, to }: FieldChange) => (to === undefined ? `${field} changed` : `${field}: ${from || "none"} → ${to || "none"}`);

/** One line for each event, for a spreadsheet. Times are UTC, so a file means the same wherever it is read. */
export function auditCsv(events: readonly AuditEvent[]): string {
  const lines = events.map(({ id, at, byName, via, area, action, about, detail, changes }) => [
    String(id),
    new Date(at).toISOString(),
    via === "command" ? "Command line" : byName || "Not signed in",
    area,
    action.replaceAll("_", " "),
    about,
    detail,
    changes.map(changeText).join("; "),
  ]);
  return [["ID", "Time (UTC)", "Who", "Area", "Action", "About", "Detail", "Changes"], ...lines].map((line) => line.map(cell).join(",")).join("\r\n");
}
