import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { keyInBranch, type Links, type TimerTask, type WorkContext } from "@kavri/core";
import { ApiError } from "./http.js";

export const COLUMNS = ["todo", "doing", "review", "done"] as const;
export type Column = (typeof COLUMNS)[number];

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
  /** Starts the keys of its tasks. */
  prefix: string;
  repos: string[];
  /** Whether time on it is submitted for someone to look over. Off unless someone turns it on. */
  needsReview: boolean;
  archived: boolean;
}
export interface Task {
  id: string;
  /** Such as `BOOK-12`. It never changes, even when the task moves to another project. */
  key: string;
  projectId: string;
  personId: string | null;
  name: string;
  column: Column;
  archived: boolean;
}
export interface WorkType {
  id: string;
  name: string;
  archived: boolean;
}
/** One person's time on one project in one week, given to someone else to look over. */
export interface ProjectReview {
  personId: string;
  projectId: string;
  /** The Monday it starts on. */
  week: string;
  start: number;
  end: number;
  status: "submitted" | "reviewed" | "returned";
  note: string;
  submittedAt: number;
  decidedAt: number | null;
  decidedBy: string | null;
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
export interface SharedEntry extends Links {
  id: string;
  personId: string;
  key: string;
  start: number;
  end: number;
}

/** Whose entries someone may see: their own, and with `reviewer`, what others submitted for review. */
export interface Viewer {
  id: string;
  reviewer: boolean;
}

/**
 * Whether an entry is, or would be on another project, part of time that was submitted for review. That time cannot
 * change. An entry belongs to the week it starts in.
 */
const lockedOn = (project: string) => `EXISTS (SELECT 1 FROM reviews WHERE reviews.user_id = entries.user_id
  AND reviews.project_id = ${project} AND reviews.status IN ('submitted', 'reviewed')
  AND entries.agent_id IS NULL AND entries.start_at >= reviews.start_at AND entries.start_at < reviews.end_at)`;
const LOCKED = lockedOn("entries.project_id");
const VISIBLE = `entries.status = 'accepted' AND (entries.user_id = ? OR (? = 1 AND ${LOCKED}))`;

type Row = Record<string, SQLInputValue>;

/** Clients, projects, tasks, plans, time off, and reviews: everything that time links to. */
export class Work {
  readonly #db: DatabaseSync;
  readonly #transaction: <T>(work: () => T) => T;

  constructor(db: DatabaseSync, transaction: <T>(work: () => T) => T) {
    this.#db = db;
    this.#transaction = transaction;
  }

  // --- Clients, projects, work types

  clients(): Client[] {
    return this.#all("SELECT * FROM clients ORDER BY name COLLATE NOCASE, id").map((row) => ({
      id: String(row.id),
      name: String(row.name),
      contact: String(row.contact),
      archived: row.archived_at !== null,
    }));
  }

  projects(): Project[] {
    const repos = new Map<string, string[]>();
    for (const row of this.#all("SELECT * FROM repo_rules ORDER BY context_key")) {
      const id = String(row.project_id);
      repos.set(id, [...(repos.get(id) ?? []), String(row.context_key)]);
    }
    return this.#all("SELECT * FROM projects ORDER BY name COLLATE NOCASE, id").map((row) => ({
      id: String(row.id),
      clientId: textOrNull(row.client_id),
      name: String(row.name),
      prefix: String(row.prefix),
      repos: repos.get(String(row.id)) ?? [],
      needsReview: row.needs_review === 1,
      archived: row.archived_at !== null,
    }));
  }

  workTypes(): WorkType[] {
    return this.#all("SELECT * FROM work_types ORDER BY name COLLATE NOCASE, id").map((row) => ({
      id: String(row.id),
      name: String(row.name),
      archived: row.archived_at !== null,
    }));
  }

  addClient({ name, contact = "" }: { name: string; contact?: string }, now: number) {
    const id = randomUUID();
    this.#run("INSERT INTO clients (id, name, contact, created_at) VALUES (?, ?, ?, ?)", id, name.trim(), contact.trim(), now);
    return id;
  }

  changeClient(id: string, changes: { name?: string; contact?: string; archived?: boolean }, now: number) {
    this.#update("clients", id, {
      name: changes.name?.trim(),
      contact: changes.contact?.trim(),
      archived_at: archivedAt(changes.archived, now),
    });
  }

  addWorkType(name: string, now: number) {
    const id = randomUUID();
    this.#unique("There is already a work type with that name.", () =>
      this.#run("INSERT INTO work_types (id, name, created_at) VALUES (?, ?, ?)", id, name.trim(), now),
    );
    return id;
  }

  changeWorkType(id: string, changes: { name?: string; archived?: boolean }, now: number) {
    this.#unique("There is already a work type with that name.", () =>
      this.#update("work_types", id, { name: changes.name?.trim(), archived_at: archivedAt(changes.archived, now) }),
    );
  }

  addProject(fields: { name: string; clientId?: string | null; prefix?: string; repos?: string[]; needsReview?: boolean }, now: number) {
    const id = randomUUID();
    return this.#transaction(() => {
      if (fields.clientId) this.#need("clients", fields.clientId);
      const prefix = fields.prefix?.toUpperCase() ?? this.#freePrefix(fields.name);
      this.#unique("Another project's task keys already start with that.", () =>
        this.#run(
          "INSERT INTO projects (id, client_id, name, prefix, needs_review, created_at) VALUES (?, ?, ?, ?, ?, ?)",
          id,
          fields.clientId ?? null,
          fields.name.trim(),
          prefix,
          fields.needsReview ? 1 : 0,
          now,
        ),
      );
      this.#setRepos(id, fields.repos ?? []);
      return id;
    });
  }

  changeProject(
    id: string,
    changes: { name?: string; clientId?: string | null; repos?: string[]; needsReview?: boolean; archived?: boolean },
    now: number,
  ) {
    this.#transaction(() => {
      if (changes.clientId) this.#need("clients", changes.clientId);
      this.#update("projects", id, {
        name: changes.name?.trim(),
        client_id: changes.clientId,
        needs_review: changes.needsReview === undefined ? undefined : changes.needsReview ? 1 : 0,
        archived_at: archivedAt(changes.archived, now),
      });
      // Time that was still waiting is no one else's business now. What was already reviewed stays as it was.
      if (changes.needsReview === false) {
        this.#run("DELETE FROM reviews WHERE project_id = ? AND status <> 'reviewed'", id);
        // A reviewed week ends with its last entry, so that later time in it can still be saved.
        this.#run(
          `UPDATE reviews SET end_at = MIN(end_at, COALESCE((SELECT MAX(entries.start_at) + 1 FROM entries
             WHERE entries.user_id = reviews.user_id AND entries.project_id = reviews.project_id
             AND entries.status = 'accepted' AND entries.agent_id IS NULL
             AND entries.start_at >= reviews.start_at AND entries.start_at < reviews.end_at), start_at + 1)) WHERE project_id = ?`,
          id,
        );
      }
      if (changes.repos) this.#setRepos(id, changes.repos);
    });
  }

  /** Time already accepted for a new repo joins the project, unless it has one, or that week on the project was submitted. */
  #setRepos(projectId: string, repos: readonly string[]) {
    const wanted = new Set(repos);
    for (const key of wanted) {
      const taken = this.#get(
        "SELECT name FROM repo_rules JOIN projects ON projects.id = project_id WHERE context_key = ? AND project_id <> ?",
        key,
        projectId,
      );
      if (taken) throw new ApiError(409, "repo_taken", `${key} already belongs to ${String(taken.name)}.`);
    }
    for (const { context_key: key } of this.#all("SELECT context_key FROM repo_rules WHERE project_id = ?", projectId)) {
      if (!wanted.delete(String(key))) this.#run("DELETE FROM repo_rules WHERE context_key = ?", key!);
    }
    for (const key of wanted) {
      this.#run("INSERT INTO repo_rules (context_key, project_id) VALUES (?, ?)", key, projectId);
      this.#run(
        `UPDATE entries SET project_id = ? WHERE context_key = ? AND project_id IS NULL AND status = 'accepted'
         AND NOT ${lockedOn("?")}`,
        projectId,
        key,
        projectId,
      );
    }
  }

  /** Letters from the name, with a number after them when another project has those. */
  #freePrefix(name: string): string {
    const letters = name.normalize("NFD").toUpperCase().replace(/[^A-Z]/g, "");
    const start = letters.length < 2 ? "TASK" : letters.slice(0, 4);
    for (let number = 1; ; number++) {
      const prefix = number === 1 ? start : `${start}${number}`;
      if (!this.#get("SELECT 1 FROM projects WHERE prefix = ?", prefix)) return prefix;
    }
  }

  /** Only something that nothing links to can go. Anything else is archived. */
  remove(table: "clients" | "projects" | "work_types" | "tasks", id: string) {
    this.#transaction(() => {
      this.#need(table, id);
      try {
        if (table === "projects") this.#run("DELETE FROM repo_rules WHERE project_id = ?", id);
        this.#run(`DELETE FROM ${table} WHERE id = ?`, id);
      } catch (error) {
        if (!isConstraint(error, "FOREIGN KEY")) throw error;
        throw new ApiError(409, "in_use", "Other records link to this, so it cannot be deleted. Archive it instead.");
      }
    });
  }

  // --- Tasks

  tasks(): Task[] {
    return this.#all("SELECT * FROM tasks ORDER BY position, created_at, id").map((row) => ({
      id: String(row.id),
      key: String(row.key),
      projectId: String(row.project_id),
      personId: textOrNull(row.user_id),
      name: String(row.name),
      column: row.board_column as Column,
      archived: row.archived_at !== null,
    }));
  }

  addTask(
    { name, projectId, personId = null, column = "todo" }: { name: string; projectId: string; personId?: string | null; column?: Column },
    now: number,
  ) {
    const id = randomUUID();
    return this.#transaction(() => {
      this.#need("projects", projectId);
      if (personId) this.#need("users", personId);
      const project = this.#get("UPDATE projects SET next_task = next_task + 1 WHERE id = ? RETURNING prefix, next_task - 1 AS number", projectId)!;
      this.#run(
        `INSERT INTO tasks (id, key, project_id, user_id, name, board_column, position, created_at)
         VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM tasks), ?)`,
        id,
        `${String(project.prefix)}-${Number(project.number)}`,
        projectId,
        personId,
        name.trim(),
        column,
        now,
      );
      return id;
    });
  }

  /** `before` is the task to put it in front of, or null for the end of the column. */
  changeTask(
    id: string,
    changes: {
      name?: string;
      projectId?: string;
      personId?: string | null;
      archived?: boolean;
      column?: Column;
      before?: string | null;
    },
    now: number,
  ) {
    this.#transaction(() => {
      const task = this.#need("tasks", id);
      if (changes.personId) this.#need("users", changes.personId);
      if (changes.projectId !== undefined && changes.projectId !== task.project_id) {
        this.#need("projects", changes.projectId);
        if (this.#get(`SELECT 1 FROM entries WHERE task_id = ? AND (${LOCKED} OR ${lockedOn("?")}) LIMIT 1`, id, changes.projectId)) {
          throw new ApiError(409, "time_locked", "Some of this task's time falls in a week that was submitted for review, so it cannot change project.");
        }
        this.#run("UPDATE entries SET project_id = ? WHERE task_id = ?", changes.projectId, id);
      }
      this.#update("tasks", id, {
        name: changes.name?.trim(),
        project_id: changes.projectId,
        user_id: changes.personId,
        board_column: changes.column,
        archived_at: archivedAt(changes.archived, now),
      });
      const moved = changes.column !== undefined && changes.column !== task.board_column;
      if (!moved && changes.before === undefined) return;
      const order = this.#all("SELECT id FROM tasks WHERE id <> ? ORDER BY position, created_at, id", id).map((row) => String(row.id));
      const at = changes.before ? order.indexOf(changes.before) : -1;
      order.splice(at < 0 ? order.length : at, 0, id);
      order.forEach((other, position) => this.#run("UPDATE tasks SET position = ? WHERE id = ?", position + 1, other));
    });
  }

  // --- Linking time

  /** Works out what drafts are probably for, from a timer's task, the branch, or the repo. */
  suggester(): (context: WorkContext, taskId?: string) => Links {
    const tasks = this.tasks();
    const open = new Map(tasks.filter((task) => !task.archived).map((task) => [task.key, task]));
    const rules = new Map(this.projects().flatMap((project) => project.repos.map((repo) => [repo, project.id] as const)));
    return (context, taskId) => {
      const key = taskId === undefined ? keyInBranch(context.branch, open.keys()) : undefined;
      const task = taskId === undefined ? key && open.get(key) : tasks.find(({ id }) => id === taskId);
      const projectId = task ? task.projectId : rules.get(context.key);
      return { ...(projectId && { projectId }), ...(task && { taskId: task.id }) };
    };
  }

  /** Checks links and fills in the project from the task. */
  settle({ projectId, taskId, workTypeId }: Links): Links {
    if (workTypeId !== undefined) this.#need("work_types", workTypeId);
    if (taskId !== undefined) projectId = String(this.#need("tasks", taskId).project_id);
    else if (projectId !== undefined) this.#need("projects", projectId);
    return { ...(projectId && { projectId }), ...(taskId && { taskId }), ...(workTypeId && { workTypeId }) };
  }

  /** Tasks for starting a timer, without anything else about the people or clients. */
  timerTasks(person: string | null): TimerTask[] {
    const projects = new Map(this.projects().map((project) => [project.id, project]));
    return this.tasks().flatMap(({ id, key, name, column, projectId, personId, archived }) => {
      const project = projects.get(projectId)!;
      if (archived || project.archived) return [];
      return [{ id, key, name, column, projectName: project.name, repos: project.repos, mine: person !== null && personId === person }];
    });
  }

  hasTask(id: string): boolean {
    return this.#get("SELECT 1 FROM tasks WHERE id = ?", id) !== undefined;
  }

  /** Whether saving time here, or changing any of these entries, would change time that was submitted for review. */
  isLocked(person: string | null, saving: { start: number; projectId?: string } | undefined, entryIds: readonly string[]): boolean {
    if (person === null) return false;
    const into =
      saving?.projectId !== undefined &&
      this.#get(
        `SELECT 1 FROM reviews WHERE user_id = ? AND project_id = ? AND status IN ('submitted', 'reviewed')
         AND start_at <= ? AND end_at > ?`,
        person,
        saving.projectId,
        saving.start,
        saving.start,
      );
    return Boolean(
      into ||
        this.#get(
          `SELECT 1 FROM entries WHERE user_id = ? AND id IN (SELECT value FROM json_each(?)) AND ${LOCKED} LIMIT 1`,
          person,
          JSON.stringify(entryIds),
        ),
    );
  }

  // --- Time that a viewer may see

  /** Accepted time of people, never of agents. */
  entries(viewer: Viewer, range: { from: number; to: number } | { taskId: string }): SharedEntry[] {
    const [where, ...values] =
      "taskId" in range
        ? (["entries.task_id = ?", range.taskId] as const)
        : (["entries.start_at < ? AND entries.end_at > ?", range.to, range.from] as const);
    return this.#all(
      `SELECT * FROM entries WHERE ${VISIBLE} AND entries.agent_id IS NULL AND ${where} ORDER BY start_at, id`,
      viewer.id,
      viewer.reviewer ? 1 : 0,
      ...values,
    ).map((row) => ({
      id: String(row.id),
      personId: String(row.user_id),
      key: String(row.context_key),
      start: Number(row.start_at),
      end: Number(row.end_at),
      ...linksOf(row),
    }));
  }

  /** All time ever linked to each task. Agents are counted apart. */
  taskTimes(viewer: Viewer): { taskId: string; person: number; agent: number }[] {
    return this.#all(
      `SELECT task_id, SUM(CASE WHEN agent_id IS NULL THEN end_at - start_at ELSE 0 END) AS person,
              SUM(CASE WHEN agent_id IS NULL THEN 0 ELSE end_at - start_at END) AS agent
       FROM entries WHERE ${VISIBLE} AND task_id IS NOT NULL GROUP BY task_id`,
      viewer.id,
      viewer.reviewer ? 1 : 0,
    ).map((row) => ({ taskId: String(row.task_id), person: Number(row.person), agent: Number(row.agent) }));
  }

  // --- Review, for projects that ask for it

  reviews(viewer: Viewer, from: string, to: string): (ProjectReview & { total: number })[] {
    return this.#all(
      `SELECT reviews.*, (SELECT COALESCE(SUM(entries.end_at - entries.start_at), 0) FROM entries
         WHERE entries.user_id = reviews.user_id AND entries.project_id = reviews.project_id
         AND entries.status = 'accepted' AND entries.agent_id IS NULL
         AND entries.start_at >= reviews.start_at AND entries.start_at < reviews.end_at) AS total
       FROM reviews WHERE week >= ? AND week <= ? AND (user_id = ? OR (? = 1 AND status <> 'returned'))
       ORDER BY week DESC, user_id, project_id`,
      from,
      to,
      viewer.id,
      viewer.reviewer ? 1 : 0,
    ).map((row) => ({
      personId: String(row.user_id),
      projectId: String(row.project_id),
      week: String(row.week),
      start: Number(row.start_at),
      end: Number(row.end_at),
      status: row.status as ProjectReview["status"],
      note: String(row.note),
      submittedAt: Number(row.submitted_at),
      decidedAt: row.decided_at === null ? null : Number(row.decided_at),
      decidedBy: textOrNull(row.decided_by),
      total: Number(row.total),
    }));
  }

  /** Submits the person's week on every project that asks for review. Time on other projects is never part of it. */
  submitWeek(person: string, { week, start, end }: { week: string; start: number; end: number }, now: number) {
    const { changes } = this.#run(
      `INSERT INTO reviews (user_id, project_id, week, start_at, end_at, status, submitted_at)
       SELECT DISTINCT entries.user_id, projects.id, ?, ?, ?, 'submitted', ? FROM entries
         JOIN projects ON projects.id = entries.project_id AND projects.needs_review = 1
         WHERE entries.user_id = ? AND entries.status = 'accepted' AND entries.agent_id IS NULL
         AND entries.start_at >= ? AND entries.start_at < ?
       ON CONFLICT (user_id, project_id, week) DO UPDATE SET start_at = excluded.start_at, end_at = excluded.end_at,
         status = 'submitted', note = '', submitted_at = excluded.submitted_at, decided_at = NULL, decided_by = NULL
         WHERE reviews.status = 'returned'`,
      week,
      start,
      end,
      now,
      person,
      start,
      end,
    );
    if (Number(changes) === 0) {
      throw new ApiError(409, "nothing_to_submit", "This week has no accepted time that still needs review.");
    }
  }

  takeBackWeek(person: string, week: string) {
    const { changes } = this.#run("DELETE FROM reviews WHERE user_id = ? AND week = ? AND status = 'submitted'", person, week);
    if (Number(changes) === 0) {
      throw new ApiError(409, "not_waiting", "Nothing in this week is waiting for review. Ask for it to be sent back.");
    }
  }

  /** `submittedAt` shows which version was looked at, in case it was taken back and sent again. */
  decideReview(
    decider: string,
    { personId, projectId, week, status, submittedAt, note = "" }: {
      personId: string;
      projectId: string;
      week: string;
      status: "reviewed" | "returned";
      submittedAt: number;
      note?: string;
    },
    now: number,
  ) {
    const { changes } = this.#run(
      `UPDATE reviews SET status = ?, note = ?, decided_at = ?, decided_by = ?
       WHERE user_id = ? AND project_id = ? AND week = ? AND submitted_at = ? AND status <> 'returned'`,
      status,
      note.trim(),
      now,
      decider,
      personId,
      projectId,
      week,
      submittedAt,
    );
    if (Number(changes) === 0) throw new ApiError(409, "review_changed", "This changed since you opened it. Look at it again.");
  }

  // --- Plans and time off

  plans(person: string | undefined, from: string, to: string) {
    return this.#all(
      "SELECT * FROM plans WHERE week >= ? AND week <= ? AND (? IS NULL OR user_id = ?) ORDER BY week",
      from,
      to,
      person ?? null,
      person ?? null,
    ).map((row) => ({
      personId: String(row.user_id),
      projectId: String(row.project_id),
      week: String(row.week),
      hours: Number(row.hours),
    }));
  }

  setPlan({ personId, projectId, week, hours }: { personId: string; projectId: string; week: string; hours: number }) {
    this.#transaction(() => {
      this.#need("users", personId);
      this.#need("projects", projectId);
      if (hours === 0) {
        this.#run("DELETE FROM plans WHERE user_id = ? AND project_id = ? AND week = ?", personId, projectId, week);
        return;
      }
      this.#run(
        `INSERT INTO plans (user_id, project_id, week, hours) VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id, project_id, week) DO UPDATE SET hours = excluded.hours`,
        personId,
        projectId,
        week,
        hours,
      );
    });
  }

  timeOff(person: string | undefined): TimeOff[] {
    return this.#all("SELECT * FROM time_off WHERE ? IS NULL OR user_id = ? ORDER BY first_day, id", person ?? null, person ?? null).map(
      (row) => ({
        id: String(row.id),
        personId: String(row.user_id),
        kind: String(row.kind),
        firstDay: String(row.first_day),
        lastDay: String(row.last_day),
        status: row.status as TimeOff["status"],
        decidedBy: textOrNull(row.decided_by),
      }),
    );
  }

  /** A reviewer's own time off needs no one else. */
  askTimeOff({ id: person, reviewer }: Viewer, fields: { kind: string; firstDay: string; lastDay: string }, now: number) {
    const id = randomUUID();
    this.#transaction(() => {
      const clash = this.#get(
        "SELECT 1 FROM time_off WHERE user_id = ? AND status <> 'declined' AND first_day <= ? AND last_day >= ?",
        person,
        fields.lastDay,
        fields.firstDay,
      );
      if (clash) throw new ApiError(409, "overlap", "You already have time off on some of those days.");
      this.#run(
        `INSERT INTO time_off (id, user_id, kind, first_day, last_day, status, decided_by, decided_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        person,
        fields.kind.trim(),
        fields.firstDay,
        fields.lastDay,
        reviewer ? "approved" : "waiting",
        reviewer ? person : null,
        reviewer ? now : null,
        now,
      );
    });
    return id;
  }

  decideTimeOff(decider: string, id: string, status: "approved" | "declined", now: number) {
    this.#need("time_off", id);
    this.#run("UPDATE time_off SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?", status, decider, now, id);
  }

  removeTimeOff(person: string, id: string) {
    if (Number(this.#run("DELETE FROM time_off WHERE id = ? AND user_id = ?", id, person).changes) === 0) missing();
  }

  hours(person: string | undefined) {
    return this.#all(
      `SELECT id, name, weekly_hours, days_off FROM users
       WHERE disabled_at IS NULL AND (? IS NULL OR id = ?) ORDER BY name COLLATE NOCASE, id`,
      person ?? null,
      person ?? null,
    ).map((row) => ({
      id: String(row.id),
      name: String(row.name),
      weeklyHours: Number(row.weekly_hours),
      daysOff: row.days_off === null ? null : Number(row.days_off),
    }));
  }

  setHours(id: string, { weeklyHours, daysOff }: { weeklyHours?: number; daysOff?: number | null }) {
    this.#update("users", id, { weekly_hours: weeklyHours, days_off: daysOff });
  }

  // --- Shared

  #all(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.#db.prepare(sql).all(...values) as Row[];
  }
  #get(sql: string, ...values: SQLInputValue[]): Row | undefined {
    return this.#db.prepare(sql).get(...values) as Row | undefined;
  }
  #run(sql: string, ...values: SQLInputValue[]) {
    return this.#db.prepare(sql).run(...values);
  }

  #need(table: "clients" | "projects" | "work_types" | "tasks" | "users" | "time_off", id: string): Row {
    return this.#get(`SELECT * FROM ${table} WHERE id = ?`, id) ?? missing();
  }

  /** Leaves out fields that were not given. Column names come from this file only. */
  #update(table: "clients" | "projects" | "work_types" | "tasks" | "users", id: string, fields: Record<string, SQLInputValue | undefined>) {
    this.#need(table, id);
    const given = Object.entries(fields).filter((field): field is [string, SQLInputValue] => field[1] !== undefined);
    if (given.length === 0) return;
    this.#run(`UPDATE ${table} SET ${given.map(([name]) => `${name} = ?`).join(", ")} WHERE id = ?`, ...given.map(([, value]) => value), id);
  }

  #unique(message: string, work: () => void) {
    try {
      work();
    } catch (error) {
      if (isConstraint(error, "UNIQUE")) throw new ApiError(409, "name_taken", message);
      throw error;
    }
  }
}

export function linksOf(row: Record<string, unknown>): Links {
  return {
    ...(row.project_id != null && { projectId: String(row.project_id) }),
    ...(row.task_id != null && { taskId: String(row.task_id) }),
    ...(row.work_type_id != null && { workTypeId: String(row.work_type_id) }),
  };
}

const textOrNull = (value: SQLInputValue | undefined) => (value == null ? null : String(value));
const archivedAt = (archived: boolean | undefined, now: number) => (archived === undefined ? undefined : archived ? now : null);
const isConstraint = (error: unknown, kind: string) => error instanceof Error && error.message.includes(`${kind} constraint failed`);

function missing(): never {
  throw new ApiError(404, "not_found", "That no longer exists. Load the page again.");
}
