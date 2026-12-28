import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, renameSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { defaultSessionOptions, type ActivityEvent, type Actor, type Commit, type Links, type Mark, type NewEvent, type NewMark, type PresenceMark, type Stop, type TimeEntry, type WorkContext } from "@kavri/core";
import { cleanEmail, type Role } from "./access.js";
import type { Caller } from "./http.js";
import { cleanCode, newRecoveryCodes, newSecret, stepOf } from "./two-factor.js";
import { Repos } from "./repos.js";
import { Audit, type FieldChange } from "./audit.js";
import { Secrets, WrongKey, type Keys } from "./secrets.js";
import { linksOf, Work } from "./work.js";

/** Whose data to use. Null means data from before the server had its first account. */
export type Person = string | null;

const MINUTE = 60_000;
const DAY = 86_400_000;
/** A sign-in ends after this long without use. */
export const SIGN_IN_MS = 30 * DAY;

export interface Device {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
  /** Set for an AI agent, which can do less than a person's own device. */
  agent: { id: string; forPerson: boolean; expiresAt: number } | null;
}

export interface Passkey {
  id: string;
  name: string;
  /** The web address it works at. */
  site: string;
  createdAt: number;
  usedAt: number | null;
}

export interface ServerSettings {
  /** Three letters, such as USD. Rates are in it, and changing it does not convert them. */
  currency: string;
  /** Everyone has to turn on two-factor before they can use the web app. */
  requireTwoFactor: boolean;
  /** Ask GitHub once a day whether there is a newer release. */
  lookForUpdates: boolean;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  /** Invited until they choose a password. */
  status: "invited" | "active" | "disabled";
  /** Signing in takes a code from their phone too. */
  twoFactor: boolean;
  createdAt: number;
}

/** Something an owner or admin did to someone's account. */
export type PersonAction =
  | "added" | "name" | "email" | "role" | "off" | "on" | "link" | "two_factor_off" | "signed_out" | "device_removed" | "projects" | "deleted";
export interface PersonChange {
  id: number;
  at: number;
  byId: string;
  byName: string;
  personId: string;
  personName: string;
  action: PersonAction;
  /** Such as the new role, or the name of a device. Never an email. */
  detail: string;
}

/** Each entry runs once, in order. Add new ones at the end; never edit an old one. */
export const migrations = [
  `CREATE TABLE devices (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE,
     created_at INTEGER NOT NULL,
     revoked_at INTEGER
   ) STRICT;
   CREATE TABLE events (
     device_id TEXT NOT NULL REFERENCES devices(id),
     id TEXT NOT NULL,
     at INTEGER NOT NULL,
     received_at INTEGER NOT NULL,
     time_zone TEXT NOT NULL,
     agent_id TEXT,
     context_key TEXT NOT NULL,
     branch TEXT,
     PRIMARY KEY (device_id, id)
   ) STRICT;
   CREATE INDEX events_at ON events(at);`,
  `CREATE TABLE entries (
     id TEXT PRIMARY KEY,
     status TEXT NOT NULL CHECK (status IN ('accepted', 'deleted')),
     start_at INTEGER NOT NULL,
     end_at INTEGER NOT NULL CHECK (end_at > start_at),
     time_zone TEXT NOT NULL,
     agent_id TEXT,
     context_key TEXT NOT NULL,
     branch TEXT,
     corrected INTEGER NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX entries_start ON entries(start_at);`,
  `CREATE TABLE marks (
     device_id TEXT NOT NULL REFERENCES devices(id),
     id TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('start', 'stop', 'note')),
     at INTEGER NOT NULL,
     received_at INTEGER NOT NULL,
     time_zone TEXT NOT NULL,
     agent_id TEXT,
     context_key TEXT,
     branch TEXT,
     text TEXT,
     PRIMARY KEY (device_id, id)
   ) STRICT;
   CREATE INDEX marks_at ON marks(at);`,
  // SQLite cannot change a CHECK, so allowing "pause" means copying the table.
  `CREATE TABLE marks_new (
     device_id TEXT NOT NULL REFERENCES devices(id),
     id TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('start', 'stop', 'note', 'pause')),
     at INTEGER NOT NULL,
     received_at INTEGER NOT NULL,
     time_zone TEXT NOT NULL,
     agent_id TEXT,
     context_key TEXT,
     branch TEXT,
     text TEXT,
     PRIMARY KEY (device_id, id)
   ) STRICT;
   INSERT INTO marks_new SELECT * FROM marks ORDER BY rowid;
   DROP TABLE marks;
   ALTER TABLE marks_new RENAME TO marks;
   CREATE INDEX marks_at ON marks(at);`,
  // Data from before accounts has no user_id until the first account claims it.
  `CREATE TABLE users (
     id TEXT PRIMARY KEY,
     email TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'user', 'reporting')),
     password_hash TEXT,
     created_at INTEGER NOT NULL,
     disabled_at INTEGER
   ) STRICT;
   CREATE TABLE sign_ins (
     token_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id),
     created_at INTEGER NOT NULL,
     used_at INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX sign_ins_user ON sign_ins(user_id);
   CREATE TABLE password_links (
     token_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id),
     expires_at INTEGER NOT NULL
   ) STRICT;
   ALTER TABLE devices ADD COLUMN user_id TEXT REFERENCES users(id);
   ALTER TABLE devices ADD COLUMN kind TEXT NOT NULL DEFAULT 'client' CHECK (kind IN ('client', 'web'));
   ALTER TABLE devices ADD COLUMN last_seen_at INTEGER;
   ALTER TABLE entries ADD COLUMN user_id TEXT REFERENCES users(id);
   CREATE INDEX devices_user ON devices(user_id);
   DROP INDEX entries_start;
   CREATE INDEX entries_user_start ON entries(user_id, start_at);`,
  `CREATE TABLE clients (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     contact TEXT NOT NULL DEFAULT '',
     created_at INTEGER NOT NULL,
     archived_at INTEGER
   ) STRICT;
   CREATE TABLE projects (
     id TEXT PRIMARY KEY,
     client_id TEXT REFERENCES clients(id),
     name TEXT NOT NULL,
     prefix TEXT NOT NULL UNIQUE,
     next_task INTEGER NOT NULL DEFAULT 1,
     needs_review INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL,
     archived_at INTEGER
   ) STRICT;
   CREATE INDEX projects_client ON projects(client_id);
   CREATE TABLE repo_rules (
     context_key TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id)
   ) STRICT;
   CREATE TABLE work_types (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL UNIQUE COLLATE NOCASE,
     created_at INTEGER NOT NULL,
     archived_at INTEGER
   ) STRICT;
   CREATE TABLE tasks (
     id TEXT PRIMARY KEY,
     key TEXT NOT NULL UNIQUE,
     project_id TEXT NOT NULL REFERENCES projects(id),
     user_id TEXT REFERENCES users(id),
     name TEXT NOT NULL,
     board_column TEXT NOT NULL CHECK (board_column IN ('todo', 'doing', 'review', 'done')),
     position INTEGER NOT NULL,
     created_at INTEGER NOT NULL,
     archived_at INTEGER
   ) STRICT;
   CREATE INDEX tasks_project ON tasks(project_id);
   CREATE TABLE reviews (
     user_id TEXT NOT NULL REFERENCES users(id),
     project_id TEXT NOT NULL REFERENCES projects(id),
     week TEXT NOT NULL,
     start_at INTEGER NOT NULL,
     end_at INTEGER NOT NULL CHECK (end_at > start_at),
     status TEXT NOT NULL CHECK (status IN ('submitted', 'reviewed', 'returned')),
     note TEXT NOT NULL DEFAULT '',
     submitted_at INTEGER NOT NULL,
     decided_at INTEGER,
     decided_by TEXT REFERENCES users(id),
     PRIMARY KEY (user_id, project_id, week)
   ) STRICT;
   CREATE TABLE plans (
     user_id TEXT NOT NULL REFERENCES users(id),
     project_id TEXT NOT NULL REFERENCES projects(id),
     week TEXT NOT NULL,
     hours REAL NOT NULL CHECK (hours > 0),
     PRIMARY KEY (user_id, project_id, week)
   ) STRICT;
   CREATE TABLE time_off (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id),
     kind TEXT NOT NULL,
     first_day TEXT NOT NULL,
     last_day TEXT NOT NULL CHECK (last_day >= first_day),
     status TEXT NOT NULL CHECK (status IN ('waiting', 'approved', 'declined')),
     decided_by TEXT REFERENCES users(id),
     decided_at INTEGER,
     created_at INTEGER NOT NULL
   ) STRICT;
   ALTER TABLE users ADD COLUMN weekly_hours REAL NOT NULL DEFAULT 40;
   ALTER TABLE users ADD COLUMN days_off INTEGER;
   ALTER TABLE entries ADD COLUMN project_id TEXT REFERENCES projects(id);
   ALTER TABLE entries ADD COLUMN task_id TEXT REFERENCES tasks(id);
   ALTER TABLE entries ADD COLUMN work_type_id TEXT REFERENCES work_types(id);
   ALTER TABLE marks ADD COLUMN task_id TEXT REFERENCES tasks(id);
   CREATE INDEX entries_project ON entries(project_id);
   CREATE INDEX entries_task ON entries(task_id);
   CREATE INDEX entries_key ON entries(context_key);`,
  // Allowing "commit" means copying the table again. A new idle time applies from when it was chosen.
  `CREATE TABLE marks_new (
     device_id TEXT NOT NULL REFERENCES devices(id),
     id TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('start', 'stop', 'note', 'pause', 'commit')),
     at INTEGER NOT NULL,
     received_at INTEGER NOT NULL,
     time_zone TEXT NOT NULL,
     agent_id TEXT,
     context_key TEXT,
     branch TEXT,
     text TEXT,
     task_id TEXT REFERENCES tasks(id),
     PRIMARY KEY (device_id, id)
   ) STRICT;
   INSERT INTO marks_new (device_id, id, kind, at, received_at, time_zone, agent_id, context_key, branch, text, task_id)
     SELECT device_id, id, kind, at, received_at, time_zone, agent_id, context_key, branch, text, task_id
     FROM marks ORDER BY rowid;
   DROP TABLE marks;
   ALTER TABLE marks_new RENAME TO marks;
   CREATE INDEX marks_at ON marks(at);
   CREATE TABLE idle_times (
     user_id TEXT NOT NULL REFERENCES users(id),
     since INTEGER NOT NULL,
     minutes INTEGER NOT NULL CHECK (minutes > 0),
     PRIMARY KEY (user_id, since)
   ) STRICT;`,
  // An authenticator only counts once its first code has worked. Without a number of days, activity is kept for good.
  `CREATE TABLE authenticators (
     user_id TEXT PRIMARY KEY REFERENCES users(id),
     secret TEXT NOT NULL,
     confirmed_at INTEGER,
     last_step INTEGER NOT NULL DEFAULT 0
   ) STRICT;
   CREATE TABLE recovery_codes (
     user_id TEXT NOT NULL REFERENCES users(id),
     code_hash TEXT NOT NULL,
     PRIMARY KEY (user_id, code_hash)
   ) STRICT;
   ALTER TABLE users ADD COLUMN keep_activity_days INTEGER CHECK (keep_activity_days > 0);`,
  // One name can have several first commits, such as a folder name used twice.
  `CREATE TABLE repo_ids (
     user_id TEXT NOT NULL REFERENCES users(id),
     context_key TEXT NOT NULL,
     first_commit TEXT NOT NULL,
     kept_apart INTEGER NOT NULL DEFAULT 0 CHECK (kept_apart IN (0, 1)),
     PRIMARY KEY (user_id, context_key, first_commit)
   ) STRICT;
   CREATE INDEX repo_ids_commit ON repo_ids(first_commit);`,
  // Allowing "away" and "back" means copying the table again.
  `CREATE TABLE marks_new (
     device_id TEXT NOT NULL REFERENCES devices(id),
     id TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('start', 'stop', 'note', 'pause', 'commit', 'away', 'back')),
     at INTEGER NOT NULL,
     received_at INTEGER NOT NULL,
     time_zone TEXT NOT NULL,
     agent_id TEXT,
     context_key TEXT,
     branch TEXT,
     text TEXT,
     task_id TEXT REFERENCES tasks(id),
     PRIMARY KEY (device_id, id)
   ) STRICT;
   INSERT INTO marks_new (device_id, id, kind, at, received_at, time_zone, agent_id, context_key, branch, text, task_id)
     SELECT device_id, id, kind, at, received_at, time_zone, agent_id, context_key, branch, text, task_id
     FROM marks ORDER BY rowid;
   DROP TABLE marks;
   ALTER TABLE marks_new RENAME TO marks;
   CREATE INDEX marks_at ON marks(at);
   CREATE TABLE away_limits (
     user_id TEXT NOT NULL REFERENCES users(id),
     since INTEGER NOT NULL,
     minutes INTEGER NOT NULL CHECK (minutes > 0),
     PRIMARY KEY (user_id, since)
   ) STRICT;`,
  // Recorded time that was accepted by itself, so it still gives way to time a person enters.
  `ALTER TABLE entries ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0 CHECK (automatic IN (0, 1));`,
  // Allowing "edit", "remove", and "restore" means copying the table again. The target is the note or commit they change.
  `CREATE TABLE marks_new (
     device_id TEXT NOT NULL REFERENCES devices(id),
     id TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('start', 'stop', 'note', 'pause', 'commit', 'away', 'back', 'edit', 'remove', 'restore')),
     at INTEGER NOT NULL,
     received_at INTEGER NOT NULL,
     time_zone TEXT NOT NULL,
     agent_id TEXT,
     context_key TEXT,
     branch TEXT,
     text TEXT,
     task_id TEXT REFERENCES tasks(id),
     target TEXT,
     PRIMARY KEY (device_id, id)
   ) STRICT;
   INSERT INTO marks_new (device_id, id, kind, at, received_at, time_zone, agent_id, context_key, branch, text, task_id)
     SELECT device_id, id, kind, at, received_at, time_zone, agent_id, context_key, branch, text, task_id
     FROM marks ORDER BY rowid;
   DROP TABLE marks;
   ALTER TABLE marks_new RENAME TO marks;
   CREATE INDEX marks_at ON marks(at);
   CREATE INDEX marks_target ON marks(target) WHERE target IS NOT NULL;`,
  // Access, rates, and calendars. A rate of 0 means none, and one with since = 0 counts for all time before the next.
  `CREATE TABLE settings (
     name TEXT PRIMARY KEY,
     value TEXT NOT NULL
   ) STRICT;
   ALTER TABLE projects ADD COLUMN members_only INTEGER NOT NULL DEFAULT 0 CHECK (members_only IN (0, 1));
   CREATE TABLE project_members (
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     user_id TEXT NOT NULL REFERENCES users(id),
     PRIMARY KEY (project_id, user_id)
   ) STRICT;
   CREATE INDEX project_members_user ON project_members(user_id);
   CREATE TABLE project_rates (
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     since INTEGER NOT NULL,
     cents INTEGER NOT NULL CHECK (cents >= 0),
     PRIMARY KEY (project_id, since)
   ) STRICT;
   ALTER TABLE work_types ADD COLUMN billable INTEGER NOT NULL DEFAULT 1 CHECK (billable IN (0, 1));
   CREATE TABLE calendars (
     user_id TEXT PRIMARY KEY REFERENCES users(id),
     url TEXT NOT NULL,
     titles INTEGER NOT NULL DEFAULT 0 CHECK (titles IN (0, 1))
   ) STRICT;`,
  // Who changed which account. It holds names as they were, so it still reads right after someone is deleted.
  `CREATE TABLE people_changes (
     id INTEGER PRIMARY KEY,
     at INTEGER NOT NULL,
     by_id TEXT NOT NULL,
     by_name TEXT NOT NULL,
     person_id TEXT NOT NULL,
     person_name TEXT NOT NULL,
     action TEXT NOT NULL,
     detail TEXT NOT NULL DEFAULT ''
   ) STRICT;
   CREATE INDEX people_changes_person ON people_changes(person_id);`,
  // Allowing "closed" means copying the table again. The reason says why a pause ended a session.
  `CREATE TABLE marks_new (
     device_id TEXT NOT NULL REFERENCES devices(id),
     id TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('start', 'stop', 'note', 'pause', 'commit', 'away', 'back', 'edit', 'remove', 'restore', 'closed')),
     at INTEGER NOT NULL,
     received_at INTEGER NOT NULL,
     time_zone TEXT NOT NULL,
     agent_id TEXT,
     context_key TEXT,
     branch TEXT,
     text TEXT,
     task_id TEXT REFERENCES tasks(id),
     target TEXT,
     reason TEXT,
     PRIMARY KEY (device_id, id)
   ) STRICT;
   INSERT INTO marks_new (device_id, id, kind, at, received_at, time_zone, agent_id, context_key, branch, text, task_id, target)
     SELECT device_id, id, kind, at, received_at, time_zone, agent_id, context_key, branch, text, task_id, target
     FROM marks ORDER BY rowid;
   DROP TABLE marks;
   ALTER TABLE marks_new RENAME TO marks;
   CREATE INDEX marks_at ON marks(at);
   CREATE INDEX marks_target ON marks(target) WHERE target IS NOT NULL;`,
  // A token for an AI agent: whose name its time is under, whether it may use the person's timer, and when it ends.
  `ALTER TABLE devices ADD COLUMN agent_id TEXT;
   ALTER TABLE devices ADD COLUMN for_person INTEGER NOT NULL DEFAULT 0 CHECK (for_person IN (0, 1));
   ALTER TABLE devices ADD COLUMN expires_at INTEGER;`,
  // A task's issue is kept as owner/repo#12. Each person has their own GitHub token, so they see only what GitHub shows them.
  `ALTER TABLE tasks ADD COLUMN issue TEXT;
   CREATE TABLE github_accounts (
     user_id TEXT PRIMARY KEY REFERENCES users(id),
     token TEXT NOT NULL,
     login TEXT NOT NULL
   ) STRICT;`,
  // Only the public half of a passkey is here, so it cannot be used to sign in. The site is the web address it works at.
  `CREATE TABLE passkeys (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id),
     public_key BLOB NOT NULL,
     counter INTEGER NOT NULL,
     site TEXT NOT NULL,
     name TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     used_at INTEGER
   ) STRICT;
   CREATE INDEX passkeys_user ON passkeys(user_id);`,
  // Kavri no longer keeps days off.
  `DROP TABLE time_off;
   ALTER TABLE users DROP COLUMN days_off;`,
  // Everything that is done to the server, with what was noted about accounts before. Rows can only be added.
  `CREATE TABLE audit_log (
     id INTEGER PRIMARY KEY,
     at INTEGER NOT NULL,
     by_id TEXT,
     by_name TEXT NOT NULL,
     via TEXT NOT NULL CHECK (via IN ('web', 'command')),
     area TEXT NOT NULL,
     action TEXT NOT NULL,
     person_id TEXT,
     about TEXT NOT NULL,
     detail TEXT NOT NULL,
     changes TEXT NOT NULL
   ) STRICT;
   INSERT INTO audit_log (id, at, by_id, by_name, via, area, action, person_id, about, detail, changes)
     SELECT id, at, by_id, by_name, 'web', 'people', action, person_id, person_name, detail, '[]' FROM people_changes ORDER BY id;
   DROP TABLE people_changes;
   CREATE INDEX audit_log_at ON audit_log(at);
   CREATE INDEX audit_log_person ON audit_log(person_id);
   CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'The audit log cannot be changed'); END;
   CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'The audit log cannot be changed'); END;`,
  // A week that was reviewed and then submitted again must not come loose by taking it back.
  `ALTER TABLE reviews ADD COLUMN reviewed_before INTEGER NOT NULL DEFAULT 0;`,
  // Which timer a stop is for, by its start.
  `ALTER TABLE marks ADD COLUMN started_at INTEGER;`,
];

const USERS = `SELECT users.*, EXISTS (SELECT 1 FROM authenticators
  WHERE authenticators.user_id = users.id AND confirmed_at IS NOT NULL) AS two_factor FROM users`;

/** Whatever the server has to read again, by table and column. Each has one row for a person. */
const SECRETS = [["authenticators", "secret"], ["github_accounts", "token"], ["calendars", "url"]] as const;

/** Longer silences always end a session, whatever the person chose. */
export const MAX_IDLE_MINUTES = 120;
/** Limits that a person chooses, each kept with when it was chosen. */
const LIMITS = {
  idle_times: defaultSessionOptions.idleTimeoutMs / MINUTE,
  away_limits: defaultSessionOptions.awayTimeoutMs / MINUTE,
};
type Limit = keyof typeof LIMITS;

export class Store {
  readonly #db: DatabaseSync;
  /** Clients, projects, tasks, and whatever else time links to. */
  readonly work: Work;
  /** Who changed what. */
  readonly audit: Audit;
  #depth = 0;
  /** Which names are probably the same repo. */
  readonly repos: Repos;

  /** Not there if the database was opened without a key, such as to look into a backup. */
  #secrets: Secrets | undefined;

  /** @param keys what secrets in the database are encrypted with. A database in memory makes its own */
  constructor(path: string, keys: Keys = path === ":memory:" ? { key: randomBytes(32).toString("hex") } : {}) {
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    // Large sorts would otherwise go to a file outside the data folder, and the container can write nowhere else.
    this.#db.exec("PRAGMA temp_store = MEMORY;");
    this.#migrate(path);
    this.work = new Work(this.#db, (work) => this.#transaction(work));
    this.repos = new Repos(this.#db);
    this.audit = new Audit(this.#db);
    try {
      // One at a time, or two that start together would each choose a key.
      const locked = this.#transaction(() => this.#openSecrets(keys));
      // What was there before is still in the file that SQLite writes to first.
      if (locked) this.#db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  // --- Secrets, which the server has to be able to read again

  /** Encrypts whatever is not encrypted yet, or has the key that the server made and now has a better one. Returns whether it did. */
  #openSecrets({ key, made, make, change }: Keys): boolean {
    const lock = this.#lock();
    if (lock === undefined) {
      const first = key ?? made ?? make?.();
      if (first === undefined) return false;
      this.#lockWith(first, (value) => value);
      return true;
    }
    if (key === undefined && made === undefined) {
      if (make) throw new WrongKey("The secrets in this database are encrypted, and there is no key for them.");
      return false;
    }
    this.#secrets = key === undefined ? undefined : Secrets.open(key, lock);
    if (this.#secrets) return false;
    const old = made === undefined ? undefined : Secrets.open(made, lock);
    if (!old) throw new WrongKey("The key is not the one that the secrets in this database were encrypted with.");
    this.#secrets = old;
    if (key === undefined || !change) return false;
    this.#lockWith(key, (value, about) => old.open(value, about));
    return true;
  }

  #lock(): string | undefined {
    return this.#db.prepare("SELECT value FROM settings WHERE name = 'secretLock'").get()?.value as string | undefined;
  }

  #lockWith(key: string, read: (value: string, about: string) => string) {
    const secrets = new Secrets(key);
    for (const [table, column] of SECRETS) {
      const save = this.#db.prepare(`UPDATE ${table} SET ${column} = ? WHERE user_id = ?`);
      for (const row of this.#db.prepare(`SELECT user_id, ${column} AS value FROM ${table}`).all()) {
        const [person, about] = [String(row.user_id), `${table} ${row.user_id}`];
        save.run(secrets.seal(read(String(row.value), about), about), person);
      }
    }
    this.#db.prepare("INSERT INTO settings (name, value) VALUES ('secretLock', ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value").run(secrets.lock());
    this.#secrets = secrets;
  }

  #vault(): Secrets {
    if (!this.#secrets) throw new WrongKey("The database was opened without its key.");
    return this.#secrets;
  }

  /** For a key that is lost. What it encrypted cannot be read again, so it goes, and the next start uses a new key. */
  forgetSecrets(now: number) {
    this.#transaction(() => {
      for (const user of this.users()) if (this.removeAuthenticator(user.id)) this.audit.add({ via: "command", area: "people", action: "two_factor_off", person: user }, now);
      for (const [table] of SECRETS) this.#db.exec(`DELETE FROM ${table}`);
      this.#db.exec("DELETE FROM settings WHERE name = 'secretLock'");
      this.audit.add({ via: "command", area: "server", action: "secrets_forgotten" }, now);
    });
  }

  close() {
    this.#db.close();
  }

  // --- Settings of the whole server

  settings(): ServerSettings {
    const saved = new Map(this.#db.prepare("SELECT name, value FROM settings").all().map(({ name, value }) => [String(name), String(value)]));
    return { currency: saved.get("currency") ?? "USD", requireTwoFactor: saved.get("requireTwoFactor") === "true", lookForUpdates: saved.get("lookForUpdates") === "true" };
  }

  changeSettings(changes: Partial<ServerSettings>) {
    const save = this.#db.prepare("INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value");
    this.#transaction(() => {
      for (const [name, value] of Object.entries(changes)) if (value !== undefined) save.run(name, String(value));
    });
  }

  // --- Calendars

  /** The address is as good as a password for the calendar, so only its host is ever shown. */
  calendar(person: string): { url: string; titles: boolean } | undefined {
    const row = this.#db.prepare("SELECT url, titles FROM calendars WHERE user_id = ?").get(person);
    return row && { url: this.#vault().open(String(row.url), `calendars ${person}`), titles: row.titles === 1 };
  }

  /** What may be shown of it. */
  calendarName(person: string): { host: string; titles: boolean } | null {
    const calendar = this.calendar(person);
    return calendar ? { host: new URL(calendar.url).host, titles: calendar.titles } : null;
  }

  setCalendar(person: string, { url, titles }: { url: string; titles: boolean }) {
    this.#db
      .prepare("INSERT INTO calendars (user_id, url, titles) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET url = excluded.url, titles = excluded.titles")
      .run(person, this.#vault().seal(url, `calendars ${person}`), titles ? 1 : 0);
  }

  removeCalendar(person: string) {
    this.#db.prepare("DELETE FROM calendars WHERE user_id = ?").run(person);
  }

  // --- GitHub

  /** The token is never shown again. */
  github(person: string): { token: string; login: string } | undefined {
    const row = this.#db.prepare("SELECT token, login FROM github_accounts WHERE user_id = ?").get(person);
    return row && { token: this.#vault().open(String(row.token), `github_accounts ${person}`), login: String(row.login) };
  }

  setGithub(person: string, { token, login }: { token: string; login: string }) {
    this.#db
      .prepare("INSERT INTO github_accounts (user_id, token, login) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET token = excluded.token, login = excluded.login")
      .run(person, this.#vault().seal(token, `github_accounts ${person}`), login);
  }

  removeGithub(person: string) {
    this.#db.prepare("DELETE FROM github_accounts WHERE user_id = ?").run(person);
  }

  // --- People

  hasUsers(): boolean {
    return this.#db.prepare("SELECT 1 FROM users LIMIT 1").get() !== undefined;
  }

  /**
   * Returns undefined if the email is taken. The first account is always an owner, and takes over
   * the devices and time recorded before there were accounts.
   */
  createUser(fields: { email: string; name: string; role: Role; passwordHash?: string }, now: number): User | undefined {
    const email = cleanEmail(fields.email);
    return this.#transaction(() => {
      const first = !this.hasUsers();
      const id = randomUUID();
      const added = this.#db
        .prepare(
          `INSERT INTO users (id, email, name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (email) DO NOTHING`,
        )
        .run(id, email, fields.name, first ? "owner" : fields.role, fields.passwordHash ?? null, now);
      if (added.changes === 0) return undefined;
      if (first) {
        this.#db.prepare("UPDATE devices SET user_id = ? WHERE user_id IS NULL").run(id);
        this.#db.prepare("UPDATE entries SET user_id = ? WHERE user_id IS NULL").run(id);
      }
      // Timers and notes belong to a device, so the web app has one per person. Its token is never known.
      this.#db
        .prepare("INSERT INTO devices (id, name, token_hash, created_at, user_id, kind) VALUES (?, 'Web app', ?, ?, ?, 'web')")
        .run(randomUUID(), hash(newToken("web")), now, id);
      return this.user(id);
    });
  }

  user(id: string): User | undefined {
    const row = this.#db.prepare(`${USERS} WHERE users.id = ?`).get(id);
    return row && toUser(row);
  }

  users(): User[] {
    return this.#db.prepare(`${USERS} ORDER BY name COLLATE NOCASE, id`).all().map(toUser);
  }

  userByEmail(email: string): (User & { passwordHash: string | null }) | undefined {
    const row = this.#db.prepare(`${USERS} WHERE email = ?`).get(cleanEmail(email));
    return row && { ...toUser(row), passwordHash: row.password_hash === null ? null : String(row.password_hash) };
  }

  renameUser(id: string, name: string) {
    this.#db.prepare("UPDATE users SET name = ? WHERE id = ?").run(name, id);
  }

  /** How long a silence, or being away, may last before it ends a recorded session. Earlier time keeps the limit it was recorded under. */
  setLimit(limit: Limit, id: string, minutes: number, now: number) {
    if (minutes === this.limit(limit, id)) return;
    this.#db
      .prepare(`INSERT INTO ${limit} (user_id, since, minutes) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET minutes = excluded.minutes`)
      .run(id, now, minutes);
  }

  limit(limit: Limit, person: Person): number {
    return this.limits(limit, person).at(-1)?.minutes ?? LIMITS[limit];
  }

  /** Every choice, oldest first. */
  limits(limit: Limit, person: Person): { since: number; minutes: number }[] {
    return this.#db
      .prepare(`SELECT since, minutes FROM ${limit} WHERE user_id IS ? ORDER BY since`)
      .all(person)
      .map((row) => ({ since: Number(row.since), minutes: Number(row.minutes) }));
  }

  /** The limit at any moment, for building sessions. */
  limitAt(limit: Limit, person: Person): (at: number) => number {
    const times = this.limits(limit, person).reverse();
    return (at) => (times.find(({ since }) => since <= at)?.minutes ?? LIMITS[limit]) * MINUTE;
  }

  /** Null keeps recorded activity for good. */
  setKeepActivityDays(id: string, days: number | null) {
    this.#db.prepare("UPDATE users SET keep_activity_days = ? WHERE id = ?").run(days, id);
  }

  keepActivityDays(id: string): number | null {
    const days = this.#db.prepare("SELECT keep_activity_days AS days FROM users WHERE id = ?").get(id)?.days;
    return typeof days === "number" ? days : null;
  }

  /** The newest first. Left out, `person` means everyone. */
  peopleChanges(person?: string, limit = 100): PersonChange[] {
    return this.audit.list({ area: "people", ...(person !== undefined && { about: person }) }, limit).map(({ id, at, byId, byName, via, personId, about, action, detail }) => ({
      id,
      at,
      byId: byId ?? "",
      byName: via === "command" ? "Command line" : byName,
      personId: personId ?? "",
      personName: about,
      action: action as PersonAction,
      detail,
    }));
  }

  /** `by` is left out for the command line. */
  notePersonChange(by: string | undefined, person: Pick<User, "id" | "name">, action: PersonAction, detail: string, now: number, changes: FieldChange[] = []) {
    this.audit.add({ ...(by === undefined ? { via: "command" } : { by }), area: "people", action, person, detail, changes }, now);
  }

  /** Ends every sign-in in a browser, and any password link. Devices keep recording. */
  signOutEverywhere(id: string) {
    this.#transaction(() => this.#signOutEverywhere(id));
  }

  /** Only for someone who never joined and has nothing recorded. Anyone else's account is turned off instead. */
  deleteInvited(id: string): "deleted" | "missing" | "in_use" {
    const user = this.user(id);
    if (!user) return "missing";
    if (user.status !== "invited") return "in_use";
    try {
      this.#transaction(() => {
        for (const table of ["sign_ins", "password_links", "project_members", "plans"]) this.#db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(id);
        this.#db.prepare("UPDATE tasks SET user_id = NULL WHERE user_id = ?").run(id);
        this.#db.prepare("DELETE FROM devices WHERE user_id = ? AND kind = 'web'").run(id);
        this.#db.prepare("DELETE FROM users WHERE id = ?").run(id);
      });
      return "deleted";
    } catch (error) {
      if (error instanceof Error && error.message.includes("FOREIGN KEY constraint failed")) return "in_use";
      throw error;
    }
  }

  /**
   * Everything about someone, for good: their account, time, activity, notes, devices, and submitted weeks. Only once
   * their account is off, so nothing is still recording. Tasks stay, without a person, and so does the list of what was
   * done to accounts. A table that is missing here makes this fail as a whole, since they all point at the user.
   */
  deletePerson(id: string): "deleted" | "missing" | "in_use" {
    const user = this.user(id);
    if (!user) return "missing";
    if (user.status !== "disabled") return "in_use";
    this.#transaction(() => {
      for (const table of ["events", "marks"]) this.#db.prepare(`DELETE FROM ${table} WHERE ${OWN_DEVICE}`).run(id);
      this.#db.prepare("UPDATE tasks SET user_id = NULL WHERE user_id = ?").run(id);
      this.#db.prepare("UPDATE reviews SET decided_by = NULL WHERE decided_by = ?").run(id);
      for (const table of PERSONAL) this.#db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(id);
      this.#db.prepare("DELETE FROM users WHERE id = ?").run(id);
    });
    return "deleted";
  }

  /** Turning an account off ends its sign-ins and stops its devices, and keeps its time. */
  changeUser(
    id: string,
    changes: { name?: string; email?: string; role?: Role; disabled?: boolean },
    now: number,
  ): "changed" | "missing" | "last_owner" | "email_taken" {
    const before = this.user(id);
    if (!before) return "missing";
    const email = changes.email && cleanEmail(changes.email);
    const other = email && this.userByEmail(email);
    if (other && other.id !== id) return "email_taken";
    try {
      this.#transaction(() => {
        if (changes.name) this.renameUser(id, changes.name);
        if (email) this.#db.prepare("UPDATE users SET email = ? WHERE id = ?").run(email, id);
        if (changes.role) this.#db.prepare("UPDATE users SET role = ? WHERE id = ?").run(changes.role, id);
        // Whoever made a link for this person before may not be allowed to for their new role.
        if (changes.role && changes.role !== before.role) this.#db.prepare("DELETE FROM password_links WHERE user_id = ?").run(id);
        if (changes.disabled !== undefined) {
          this.#db.prepare("UPDATE users SET disabled_at = ? WHERE id = ?").run(changes.disabled ? now : null, id);
        }
        if (changes.disabled) this.#signOutEverywhere(id);
        const owner = this.#db
          .prepare("SELECT 1 FROM users WHERE role = 'owner' AND disabled_at IS NULL AND password_hash IS NOT NULL LIMIT 1")
          .get();
        if (!owner) throw new LastOwnerError();
      });
      return "changed";
    } catch (error) {
      if (error instanceof LastOwnerError) return "last_owner";
      throw error;
    }
  }

  /** Changes the password and ends every other sign-in. */
  setPassword(userId: string, passwordHash: string, keepSignIn?: string) {
    this.#transaction(() => this.#setPassword(userId, passwordHash, keepSignIn));
  }

  #setPassword(userId: string, passwordHash: string, keepSignIn?: string) {
    this.#db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(passwordHash, userId);
    this.#signOutEverywhere(userId, keepSignIn);
  }

  #signOutEverywhere(userId: string, keep = "") {
    this.#db.prepare("DELETE FROM sign_ins WHERE user_id = ? AND token_hash <> ?").run(userId, keep);
    this.#db.prepare("DELETE FROM password_links WHERE user_id = ?").run(userId);
  }

  /** A one-time link to choose a password. A new one replaces the last. */
  createPasswordLink(userId: string, now: number): string {
    const token = newToken("join");
    const lasts = this.user(userId)?.status === "invited" ? 7 * DAY : DAY;
    this.#transaction(() => {
      this.#db.prepare("DELETE FROM password_links WHERE user_id = ?").run(userId);
      this.#db
        .prepare("INSERT INTO password_links (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
        .run(hash(token), userId, now + lasts);
    });
    return token;
  }

  userForLink(token: string, now: number): User | undefined {
    const row = this.#db
      .prepare(
        `${USERS} JOIN password_links ON users.id = password_links.user_id
         WHERE token_hash = ? AND expires_at > ? AND disabled_at IS NULL`,
      )
      .get(hash(token), now);
    return row && toUser(row);
  }

  /** Uses up the link. Returns undefined if it was already used, replaced, or too old. */
  usePasswordLink(token: string, passwordHash: string, now: number): User | undefined {
    return this.#transaction(() => {
      const user = this.userForLink(token, now);
      if (user) {
        this.#setPassword(user.id, passwordHash);
        // A link is also how someone gets their account back, so nothing that another person may have added stays.
        this.#db.prepare("DELETE FROM passkeys WHERE user_id = ?").run(user.id);
      }
      return user;
    });
  }

  // --- Passkeys

  passkeysOf(userId: string): Passkey[] {
    return this.#db.prepare("SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at, id").all(userId).map(toPasskey);
  }

  passkey(id: string): (Passkey & { person: string; publicKey: Uint8Array<ArrayBuffer>; counter: number }) | undefined {
    const row = this.#db.prepare("SELECT * FROM passkeys WHERE id = ?").get(id);
    return row && { ...toPasskey(row), person: String(row.user_id), publicKey: new Uint8Array(row.public_key as Uint8Array), counter: Number(row.counter) };
  }

  addPasskey(userId: string, key: { id: string; publicKey: Uint8Array; counter: number; site: string; name: string }, now: number): Passkey {
    this.#db
      .prepare("INSERT INTO passkeys (id, user_id, public_key, counter, site, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(key.id, userId, key.publicKey, key.counter, key.site, key.name, now);
    return { id: key.id, name: key.name, site: key.site, createdAt: now, usedAt: null };
  }

  usedPasskey(id: string, counter: number, now: number) {
    this.#db.prepare("UPDATE passkeys SET counter = ?, used_at = ? WHERE id = ?").run(counter, now, id);
  }

  removePasskey(userId: string, id: string): boolean {
    return this.#db.prepare("DELETE FROM passkeys WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
  }

  // --- Signing in

  /** The token is returned once. Only its hash is stored. */
  signIn(userId: string, now: number): string {
    const token = newToken("web");
    this.#db.prepare("DELETE FROM sign_ins WHERE used_at <= ?").run(now - SIGN_IN_MS);
    this.#db
      .prepare("INSERT INTO sign_ins (token_hash, user_id, created_at, used_at) VALUES (?, ?, ?, ?)")
      .run(hash(token), userId, now, now);
    return token;
  }

  signOut(signIn: string) {
    this.#db.prepare("DELETE FROM sign_ins WHERE token_hash = ?").run(signIn);
  }

  /** `renewed` is true about once a day, when the browser should be told to keep its cookie longer. */
  callerForSignIn(token: string, now: number): { caller: Caller; renewed: boolean; twoFactor: boolean } | undefined {
    const key = hash(token);
    const row = this.#db
      .prepare(
        `SELECT users.id, users.role, sign_ins.used_at, devices.id AS device_id,
           EXISTS (SELECT 1 FROM authenticators WHERE authenticators.user_id = users.id AND confirmed_at IS NOT NULL) AS two_factor FROM sign_ins
         JOIN users ON users.id = sign_ins.user_id
         JOIN devices ON devices.user_id = users.id AND devices.kind = 'web'
         WHERE sign_ins.token_hash = ? AND sign_ins.used_at > ? AND users.disabled_at IS NULL`,
      )
      .get(key, now - SIGN_IN_MS);
    if (!row) return undefined;
    const renewed = Number(row.used_at) < now - DAY;
    if (renewed) this.#db.prepare("UPDATE sign_ins SET used_at = ? WHERE token_hash = ?").run(now, key);
    return {
      caller: { userId: String(row.id), role: row.role as Role, deviceId: String(row.device_id), signIn: key },
      renewed,
      twoFactor: row.two_factor === 1,
    };
  }

  // --- Two-factor

  /** Replaces one that was never confirmed. Returns undefined if two-factor is already on. */
  startAuthenticator(userId: string): string | undefined {
    const secret = newSecret();
    const { changes } = this.#db
      .prepare(
        `INSERT INTO authenticators (user_id, secret) VALUES (?, ?)
         ON CONFLICT (user_id) DO UPDATE SET secret = excluded.secret WHERE confirmed_at IS NULL`,
      )
      .run(userId, this.#vault().seal(secret, `authenticators ${userId}`));
    return changes > 0 ? secret : undefined;
  }

  /** Turns two-factor on once a code works, and signs out everywhere else. Returns the recovery codes, shown once. */
  confirmAuthenticator(userId: string, code: string, now: number, keepSignIn: string): string[] | undefined {
    return this.#transaction(() => {
      if (!this.#useAuthenticator(userId, code, now, "confirmed_at IS NULL")) return undefined;
      this.#db.prepare("UPDATE authenticators SET confirmed_at = ? WHERE user_id = ?").run(now, userId);
      this.#signOutEverywhere(userId, keepSignIn);
      return this.#replaceRecoveryCodes(userId);
    });
  }

  /** Uses up a code from the app, or a recovery code. */
  useCode(userId: string, code: string, now: number): boolean {
    return this.#transaction(
      () =>
        this.#useAuthenticator(userId, code, now, "confirmed_at IS NOT NULL") ||
        this.#db.prepare("DELETE FROM recovery_codes WHERE user_id = ? AND code_hash = ?").run(userId, hash(cleanCode(code))).changes > 0,
    );
  }

  #useAuthenticator(userId: string, code: string, now: number, where: string): boolean {
    const row = this.#db.prepare(`SELECT secret, last_step FROM authenticators WHERE user_id = ? AND ${where}`).get(userId);
    const step = row && stepOf(this.#vault().open(String(row.secret), `authenticators ${userId}`), cleanCode(code), now, Number(row.last_step));
    if (step === undefined) return false;
    this.#db.prepare("UPDATE authenticators SET last_step = ? WHERE user_id = ?").run(step, userId);
    return true;
  }

  recoveryCodesLeft(userId: string): number {
    return Number(this.#db.prepare("SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?").get(userId)!.n);
  }

  /** The old ones stop working. */
  replaceRecoveryCodes(userId: string): string[] {
    return this.#transaction(() => this.#replaceRecoveryCodes(userId));
  }

  #replaceRecoveryCodes(userId: string): string[] {
    const codes = newRecoveryCodes();
    this.#db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").run(userId);
    const add = this.#db.prepare("INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)");
    for (const code of codes) add.run(userId, hash(cleanCode(code)));
    return codes;
  }

  /** Returns false if it was already off. */
  removeAuthenticator(userId: string): boolean {
    return this.#transaction(() => {
      this.#db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").run(userId);
      return this.#db.prepare("DELETE FROM authenticators WHERE user_id = ? AND confirmed_at IS NOT NULL").run(userId).changes > 0;
    });
  }

  // --- Devices

  /** The token is returned once. Only its hash is stored. */
  createDevice(name: string, person: Person = null, agent: Device["agent"] = null, now = Date.now()): { device: Device; token: string } {
    const token = newToken("kavri");
    const device: Device = { id: randomUUID(), name, createdAt: now, lastSeenAt: null, revokedAt: null, agent };
    this.#db
      .prepare("INSERT INTO devices (id, name, token_hash, created_at, user_id, agent_id, for_person, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(device.id, name, hash(token), device.createdAt, person, agent?.id ?? null, agent?.forPerson ? 1 : 0, agent?.expiresAt ?? null);
    return { device, token };
  }

  /**
   * When each device last recorded something, and whether it did so on most days before. One that recorded nothing in
   * two months is missing. This tells when someone works, so only ever show it to them.
   */
  recordingOf(person: Person, now: number): Map<string, { lastRecordedAt: number; regular: boolean }> {
    const rows = this.#db
      .prepare(
        `WITH recorded AS (
           SELECT device_id, at FROM events WHERE at >= ?1 AND at <= ?2
           UNION ALL SELECT device_id, at FROM marks WHERE kind IN ('start', 'stop', 'note') AND at >= ?1 AND at <= ?2),
         latest AS (SELECT device_id, MAX(at) AS last FROM recorded WHERE device_id IN (SELECT id FROM devices WHERE user_id IS ?3) GROUP BY device_id)
         SELECT device_id, last, COUNT(DISTINCT at / ${DAY}) AS days FROM recorded JOIN latest USING (device_id) WHERE at > last - ${14 * DAY} GROUP BY device_id`,
      )
      .all(now - 60 * DAY, now, person);
    return new Map(rows.map(({ device_id, last, days }) => [String(device_id), { lastRecordedAt: Number(last), regular: Number(days) >= 4 }]));
  }

  devicesOf(person: Person): Device[] {
    return this.#db
      .prepare("SELECT * FROM devices WHERE user_id IS ? AND kind = 'client' ORDER BY created_at, id")
      .all(person)
      .map(toDevice);
  }

  /** Every device, for the command line. */
  listDevices(): (Device & { email: string | null })[] {
    return this.#db
      .prepare(
        `SELECT devices.*, users.email FROM devices LEFT JOIN users ON users.id = user_id
         WHERE kind = 'client' ORDER BY devices.created_at, devices.id`,
      )
      .all()
      .map((row) => ({ ...toDevice(row), email: row.email === null ? null : String(row.email) }));
  }

  renameDevice(person: Person, id: string, name: string): boolean {
    return (
      this.#db
        .prepare("UPDATE devices SET name = ? WHERE id = ? AND user_id IS ? AND kind = 'client' AND revoked_at IS NULL")
        .run(name, id, person).changes > 0
    );
  }

  /** Left out, `person` means any device, which is for the command line only. */
  revokeDevice(id: string, person?: Person, now = Date.now()): boolean {
    const mine = person === undefined ? "" : "AND user_id IS ?";
    return (
      this.#db
        .prepare(`UPDATE devices SET revoked_at = ? WHERE id = ? AND kind = 'client' AND revoked_at IS NULL ${mine}`)
        .run(now, id, ...(person === undefined ? [] : [person])).changes > 0
    );
  }

  callerForDevice(token: string, now: number): Caller | undefined {
    const row = this.#db
      .prepare(
        `SELECT devices.*, users.role FROM devices
         LEFT JOIN users ON users.id = devices.user_id
         WHERE token_hash = ? AND revoked_at IS NULL AND users.disabled_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
      )
      .get(hash(token), now);
    if (!row) return undefined;
    if (Number(row.last_seen_at ?? 0) < now - MINUTE) {
      this.#db.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?").run(now, String(row.id));
    }
    const { agent } = toDevice(row);
    return {
      deviceId: String(row.id),
      userId: row.user_id === null ? null : String(row.user_id),
      role: row.role === null ? null : (row.role as Role),
      ...(agent && { agent }),
    };
  }

  // --- Time. Every read and change is limited to one person.

  /** Saves all or none. Events this device already sent are skipped. Returns how many were new. */
  addEvents(deviceId: string, events: readonly NewEvent[], receivedAt: number): number {
    const insert = this.#db.prepare(
      `INSERT INTO events (device_id, id, at, received_at, time_zone, agent_id, context_key, branch)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (device_id, id) DO NOTHING`,
    );
    return this.#transaction(() => {
      let added = 0;
      for (const event of events) {
        const result = insert.run(
          deviceId,
          event.id,
          event.at,
          receivedAt,
          event.timeZone,
          event.actor.type === "agent" ? event.actor.id : null,
          event.context.key,
          event.context.branch ?? null,
        );
        added += Number(result.changes);
      }
      return added;
    });
  }

  eventsBetween(person: Person, from: number, to: number): ActivityEvent[] {
    return this.#db
      .prepare(
        `SELECT events.* FROM events JOIN devices ON devices.id = device_id
         WHERE user_id IS ? AND at >= ? AND at <= ? ORDER BY at`,
      )
      .all(person, from, to)
      .map((row) => ({
        // Two devices may pick the same event ID, so the device is part of it here.
        id: `${row.device_id}:${row.id}`,
        deviceId: String(row.device_id),
        at: Number(row.at),
        receivedAt: Number(row.received_at),
        timeZone: String(row.time_zone),
        ...actorAndContext(row),
      }));
  }

  /** Saves all or none, like addEvents. `alone` is false inside `together`. */
  addMarks(deviceId: string, marks: readonly NewMark[], receivedAt: number, alone = true): number {
    const insert = this.#db.prepare(
      `INSERT INTO marks (device_id, id, kind, at, received_at, time_zone, agent_id, context_key, branch, text, task_id, target, reason, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (device_id, id) DO NOTHING`,
    );
    const save = () => {
      let added = 0;
      for (const mark of marks) {
        const result = insert.run(
          deviceId,
          mark.id,
          mark.kind,
          mark.at,
          receivedAt,
          mark.timeZone,
          mark.actor.type === "agent" ? mark.actor.id : null,
          "context" in mark ? mark.context.key : null,
          "context" in mark ? (mark.context.branch ?? null) : null,
          "text" in mark ? mark.text : null,
          mark.kind === "start" ? (mark.taskId ?? null) : null,
          "target" in mark ? mark.target : null,
          mark.kind === "pause" ? (mark.reason ?? null) : null,
          mark.kind === "stop" ? (mark.started ?? null) : null,
        );
        added += Number(result.changes);
      }
      return added;
    };
    return alone ? this.#transaction(save) : save();
  }

  /** Every start and stop, since a timer may have started long before the day being read. */
  timerMarks(person: Person): Mark[] {
    return this.#marks(person, "marks.kind IN ('start', 'stop')");
  }

  pausesBetween(person: Person, from: number, to: number): Mark[] {
    return this.#marks(person, "marks.kind = 'pause' AND at >= ? AND at <= ?", from, to);
  }

  /** When recording stopped, and why. */
  stopsBetween(person: Person, from: number, to: number): (Stop & { receivedAt: number })[] {
    return this.#marks(person, "marks.kind IN ('pause', 'closed') AND marks.agent_id IS NULL AND at >= ? AND at <= ?", from, to).map((mark) => ({
      at: mark.at,
      why: mark.kind === "closed" ? "closed" : mark.kind === "pause" ? (mark.reason ?? "off") : "off",
      receivedAt: mark.receivedAt ?? mark.at,
    }));
  }

  /** When devices saw their last input before a break, and when it came back. */
  presenceBetween(person: Person, from: number, to: number): PresenceMark[] {
    return this.#marks(person, "marks.kind IN ('away', 'back') AND at >= ? AND at <= ?", from, to).flatMap((mark) =>
      mark.kind === "away" || mark.kind === "back" ? [{ ...mark, deviceId: mark.id.slice(0, mark.id.indexOf(":")) }] : [],
    );
  }

  /** Names that this person recorded time under. */
  keysBetween(person: Person, from: number, to: number): Set<string> {
    const rows = this.#db.prepare(`SELECT DISTINCT context_key AS name FROM events WHERE at >= ? AND at <= ? AND ${OWN_DEVICE}`).all(from, to, person);
    return new Set(rows.map(({ name }) => String(name)));
  }

  deviceNames(person: Person): Map<string, string> {
    const rows = this.#db.prepare("SELECT id, name FROM devices WHERE user_id IS ?").all(person);
    return new Map(rows.map(({ id, name }) => [String(id), String(name)]));
  }

  notesBetween(person: Person, from: number, to: number): (Mark & { kind: "note" })[] {
    const { texts, removed } = this.#corrections(person);
    return this.#marks(person, "marks.kind = 'note' AND at >= ? AND at < ?", from, to).flatMap((mark) =>
      mark.kind !== "note" || removed.has(mark.id) ? [] : [{ ...mark, text: texts.get(mark.id) ?? mark.text }],
    );
  }

  /**
   * Several windows and devices can see one commit, and a rebase makes it again, so each shows once.
   * Git keeps the time a commit was first made when its message is changed, so one that comes later for the same
   * moment takes the earlier one's place. Those that came together were all in the log, so they are all real.
   */
  commitsBetween(person: Person, from: number, to: number): (Commit & { receivedAt: number })[] {
    const { removed } = this.#corrections(person);
    type Found = Commit & { receivedAt: number; hidden: boolean };
    const moments = new Map<string, Map<string, Found>>();
    for (const mark of this.#marks(person, "marks.kind = 'commit' AND at >= ? AND at < ?", from, to)) {
      if (mark.kind !== "commit") continue;
      const { at, context, text: subject } = mark;
      const receivedAt = mark.receivedAt!;
      const id = mark.id.slice(mark.id.indexOf(":") + 1);
      const moment = JSON.stringify([context.key, at]);
      const commits = moments.get(moment) ?? new Map<string, Found>();
      moments.set(moment, commits);
      const same = commits.get(id);
      // Another device can tell of an old commit long after it was replaced.
      commits.set(id, { id, at, context, subject, receivedAt: Math.min(receivedAt, same?.receivedAt ?? receivedAt), hidden: removed.has(id) });
    }
    return [...moments.values()].flatMap((commits) => {
      const latest = Math.max(...[...commits.values()].map(({ receivedAt }) => receivedAt));
      const subjects = new Map<string, Found>();
      const hidden = new Set<string>();
      for (const commit of commits.values()) {
        // A rebase must not bring back what the person took off.
        if (commit.hidden) hidden.add(commit.subject);
        if (commit.receivedAt === latest) subjects.set(commit.subject, commit);
      }
      return [...subjects.values()].filter(({ subject }) => !hidden.has(subject)).map(({ hidden: _, ...commit }) => commit);
    });
  }

  /** What the person changed about notes and commits. The last change to arrive counts, whatever a browser's clock says. */
  #corrections(person: Person): { texts: Map<string, string>; removed: Set<string> } {
    const texts = new Map<string, string>();
    const removed = new Set<string>();
    const rows = this.#db
      .prepare(`SELECT kind, target, text FROM marks WHERE target IS NOT NULL AND ${OWN_DEVICE} ORDER BY received_at, rowid`)
      .all(person);
    for (const { kind, target, text } of rows) {
      if (kind === "edit") texts.set(String(target), String(text));
      else if (kind === "remove") removed.add(String(target));
      else removed.delete(String(target));
    }
    return { texts, removed };
  }

  #marks(person: Person, where: string, ...values: number[]): Mark[] {
    return this.#db
      .prepare(
        `SELECT marks.* FROM marks JOIN devices ON devices.id = device_id
         WHERE user_id IS ? AND ${where} ORDER BY at, marks.rowid`,
      )
      .all(person, ...values)
      .map((row) => {
        const { actor, context } = actorAndContext(row);
        const shared = {
          id: `${row.device_id}:${row.id}`,
          at: Number(row.at),
          receivedAt: Number(row.received_at),
          timeZone: String(row.time_zone),
          actor,
        };
        if (row.kind === "start") {
          return { ...shared, kind: "start", context, ...(row.task_id !== null && { taskId: String(row.task_id) }) };
        }
        if (row.kind === "commit") return { ...shared, kind: "commit", context, text: String(row.text) };
        if (row.kind === "note") return { ...shared, kind: "note", text: String(row.text) };
        if (row.kind === "edit") return { ...shared, kind: "edit", target: String(row.target), text: String(row.text) };
        if (row.kind === "remove" || row.kind === "restore") return { ...shared, kind: row.kind, target: String(row.target) };
        if (row.kind === "pause") return { ...shared, kind: "pause", ...(row.reason !== null && { reason: row.reason as "paused" | "manual" | "skipped" }) };
        if (row.kind === "stop") return { ...shared, kind: "stop", ...(row.started_at !== null && { started: Number(row.started_at) }) };
        return { ...shared, kind: row.kind as "away" | "back" | "closed" };
      });
  }

  /** When anything recorded in the range last arrived, or 0. */
  lastReceived(person: Person, from: number, to: number): number {
    const last = (table: string, where = "1") =>
      Number(this.#db.prepare(`SELECT MAX(received_at) AS at FROM ${table} WHERE at >= ? AND at <= ? AND ${where} AND ${OWN_DEVICE}`).get(from, to, person)?.at ?? 0);
    return Math.max(last("events"), last("marks", "target IS NULL"));
  }

  /** Entries that share any time with the range. */
  entriesBetween(person: Person, from: number, to: number): TimeEntry[] {
    return this.#db
      .prepare("SELECT * FROM entries WHERE user_id IS ? AND start_at < ? AND end_at > ? ORDER BY start_at, id")
      .all(person, to, from)
      .map(toEntry);
  }

  entry(person: Person, id: string): TimeEntry | undefined {
    const row = this.#db.prepare("SELECT * FROM entries WHERE user_id IS ? AND id = ?").get(person, id);
    return row && toEntry(row);
  }

  // --- Deleting for good. These go together with other changes, so call them inside `together`.

  /** Runs several changes as one: all of them happen, or none. */
  together<T>(work: () => T): T {
    return this.#transaction(work);
  }

  /** Both ends are included. Returns how many records went. */
  deleteActivity(person: Person, from: number, to: number): number {
    // Without its activity this time cannot be worked out again, so from now on it stands alone.
    this.#db
      .prepare("UPDATE entries SET automatic = 0 WHERE user_id IS ? AND start_at <= ? AND end_at >= ? AND status = 'accepted'")
      .run(person, to, from);
    return Number(this.#db.prepare(`DELETE FROM events WHERE at >= ? AND at <= ? AND ${OWN_DEVICE}`).run(from, to, person).changes);
  }

  deletePauses(person: Person, from: number, to: number) {
    this.#db.prepare(`DELETE FROM marks WHERE kind IN ('pause', 'away', 'back', 'closed') AND at >= ? AND at <= ? AND ${OWN_DEVICE}`).run(from, to, person);
  }

  countRecorded(person: Person, from: number, to: number, actor?: Actor): { activity: number; notes: number; commits: number } {
    const [who, ...ids] = byActor(actor);
    const count = (table: string, where: string) =>
      Number(
        this.#db
          .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE at >= ? AND at < ? AND ${OWN_DEVICE} AND ${who} AND ${where}`)
          .get(from, to, person, ...ids)!.n,
      );
    return { activity: count("events", "1"), notes: count("marks", "kind = 'note'"), commits: count("marks", "kind = 'commit'") };
  }

  /** The end is left to what comes next, unless `whole`. A stop belongs to the timer before it, and a start to the one after. */
  eraseRecorded(person: Person, from: number, to: number, actor: Actor | undefined, whole: boolean) {
    const [who, ...ids] = byActor(actor);
    const until = whole ? "<=" : "<";
    this.#db.prepare(`DELETE FROM events WHERE at >= ? AND at ${until} ? AND ${OWN_DEVICE} AND ${who}`).run(from, to, person, ...ids);
    // A changed note's words are in a mark made later, so they would outlive the note.
    this.#db
      .prepare(
        `DELETE FROM marks WHERE target IS NOT NULL AND ${OWN_DEVICE} AND target IN (
           SELECT CASE kind WHEN 'note' THEN device_id || ':' || id ELSE id END FROM marks
           WHERE kind IN ('note', 'commit') AND at >= ? AND at < ? AND ${OWN_DEVICE} AND ${who})`,
      )
      .run(person, from, to, person, ...ids);
    this.#db.prepare(`DELETE FROM marks WHERE kind <> 'stop' AND target IS NULL AND at >= ? AND at < ? AND ${OWN_DEVICE} AND ${who}`).run(from, to, person, ...ids);
    this.#db.prepare(`DELETE FROM marks WHERE kind = 'stop' AND at > ? AND at <= ? AND ${OWN_DEVICE} AND ${who}`).run(from, to, person, ...ids);
  }

  eraseEntry(person: Person, id: string) {
    this.#db.prepare("DELETE FROM entries WHERE id = ? AND user_id IS ?").run(id, person);
  }

  /** Deleted records are overwritten with zeros. This does the same for copies in SQLite's log. */
  flush() {
    this.#db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  /** Everything about one person, for them to keep. Agents' time is theirs too, and says so. */
  exportOf(person: string) {
    const all = Number.MAX_SAFE_INTEGER;
    const { id, email, name, role, createdAt } = this.user(person)!;
    return {
      person: { id, email, name, role, createdAt, ...this.work.hours(person)[0], idleTimes: this.limits("idle_times", person), awayLimits: this.limits("away_limits", person), keepActivityDays: this.keepActivityDays(person), calendar: this.calendarName(person) },
      devices: this.#db.prepare("SELECT * FROM devices WHERE user_id = ? ORDER BY created_at, id").all(person).map(toDevice),
      entries: this.entriesBetween(person, 0, all),
      activity: this.eventsBetween(person, 0, all),
      marks: this.#marks(person, "1 = 1"),
      repos: this.repos.of(person),
      reviews: this.work.reviews({ id: person, reviewer: false }, "", "9"),
      plans: this.work.plans(person, "", "9"),
      ...this.work.catalog(person),
    };
  }

  /**
   * Adds or changes an entry and removes the ones it replaces, all or nothing.
   * Changes nothing if it would count another entry's time twice, if someone else has that ID, or if the time was
   * submitted for review. Links must be settled first.
   */
  putEntry(person: Person, entry: TimeEntry, replaces: readonly string[], now: number): "saved" | "overlap" | "locked" {
    return this.#transaction(() => this.#putEntry(person, entry, replaces, now));
  }

  /**
   * Adds many entries and never changes one that is there, even one that was deleted since, so the same file can be
   * sent again. Says why any were left out.
   */
  importEntries(person: Person, entries: readonly TimeEntry[], now: number) {
    const known = this.#db.prepare("SELECT 1 FROM entries WHERE id = ?");
    return this.#transaction(() =>
      entries.map((entry) => ({
        id: entry.id,
        result: known.get(entry.id) ? ("known" as const) : this.#putEntry(person, entry, [], now, true),
      })),
    );
  }

  /** Removes many entries, apart from those in a week submitted for review. Returns how many went. */
  removeEntries(person: Person, ids: readonly string[]): number {
    return this.#transaction(() => ids.filter((id) => this.#removeEntry(person, id) === "removed").length);
  }

  /**
   * Gives many entries new links, and leaves everything else about them alone. Links must be settled first.
   * Choosing what time is for is a decision, so it is no longer only recorded time, unless this puts back what it was.
   */
  linkEntries(person: Person, changes: readonly ({ id: string; automatic?: boolean } & Links)[], now: number): { id: string; reason: "locked" | "missing" }[] {
    const save = this.#db.prepare(
      "UPDATE entries SET project_id = ?, task_id = ?, work_type_id = ?, automatic = ?, updated_at = ? WHERE id = ? AND user_id IS ?",
    );
    return this.#transaction(() =>
      changes.flatMap(({ id, projectId, taskId, workTypeId, automatic = false }): { id: string; reason: "locked" | "missing" }[] => {
        const entry = this.entry(person, id);
        if (!entry || entry.status === "deleted") return [{ id, reason: "missing" }];
        const into = entry.actor.type === "agent" ? undefined : { start: entry.start, ...(projectId && { projectId }) };
        if (this.work.isLocked(person, into, [id])) return [{ id, reason: "locked" }];
        save.run(projectId ?? null, taskId ?? null, workTypeId ?? null, automatic ? 1 : 0, now, id, person);
        return [];
      }),
    );
  }

  /** `keep` leaves entries alone that were accepted by themselves too. */
  #putEntry(person: Person, entry: TimeEntry, replaces: readonly string[], now: number, keep = false): "saved" | "overlap" | "locked" {
    const agentId = entry.actor.type === "agent" ? entry.actor.id : null;
    const ignored = JSON.stringify([entry.id, ...replaces]);
    if (this.#db.prepare("SELECT 1 FROM entries WHERE id = ? AND user_id IS NOT ?").get(entry.id, person)) return "overlap";
    if (this.work.isLocked(person, agentId === null ? entry : undefined, [entry.id, ...replaces])) return "locked";
    const others = this.#db
      .prepare(
        `SELECT * FROM entries WHERE user_id IS ? AND start_at < ? AND end_at > ? AND agent_id IS ?
         AND id NOT IN (SELECT value FROM json_each(?))`,
      )
      .all(person, entry.end, entry.start, agentId, ignored)
      .map(toEntry);
    if (others.some((other) => keep || !other.automatic)) return "overlap";
    if (this.work.isLocked(person, undefined, others.map(({ id }) => id))) return "locked";
    for (const other of others) this.#cutOut(person, other, entry);
    this.#db
      .prepare("DELETE FROM entries WHERE user_id IS ? AND id <> ? AND id IN (SELECT value FROM json_each(?))")
      .run(person, entry.id, ignored);
    this.#db
      .prepare(
        `INSERT INTO entries (id, status, start_at, end_at, time_zone, agent_id, context_key, branch,
                              corrected, created_at, updated_at, user_id, project_id, task_id, work_type_id, automatic)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET status = excluded.status, start_at = excluded.start_at,
           end_at = excluded.end_at, time_zone = excluded.time_zone, agent_id = excluded.agent_id,
           context_key = excluded.context_key, branch = excluded.branch,
           corrected = excluded.corrected, updated_at = excluded.updated_at,
           project_id = excluded.project_id, task_id = excluded.task_id, work_type_id = excluded.work_type_id,
           automatic = excluded.automatic`,
      )
      .run(
        entry.id,
        entry.status,
        entry.start,
        entry.end,
        entry.timeZone,
        agentId,
        entry.context.key,
        entry.context.branch ?? null,
        entry.corrected ? 1 : 0,
        now,
        now,
        person,
        entry.projectId ?? null,
        entry.taskId ?? null,
        entry.workTypeId ?? null,
        entry.automatic ? 1 : 0,
      );
    return "saved";
  }

  /** Makes room in an automatic entry and keeps what is left on either side, since its activity may be gone. */
  #cutOut(person: Person, { id, start, end }: TimeEntry, hole: { start: number; end: number }) {
    const before = hole.start > start;
    if (hole.end < end) {
      this.#db
        .prepare(
          `INSERT INTO entries (id, status, start_at, end_at, time_zone, agent_id, context_key, branch, corrected,
                                created_at, updated_at, user_id, project_id, task_id, work_type_id, automatic)
           SELECT ?, status, ?, end_at, time_zone, agent_id, context_key, branch, corrected,
                  created_at, updated_at, user_id, project_id, task_id, work_type_id, automatic
           FROM entries WHERE id = ? AND user_id IS ?`,
        )
        .run(randomUUID(), hole.end, id, person);
    }
    if (before) this.#db.prepare("UPDATE entries SET end_at = ? WHERE id = ? AND user_id IS ?").run(hole.start, id, person);
    else this.#db.prepare("DELETE FROM entries WHERE id = ? AND user_id IS ?").run(id, person);
  }

  removeEntry(person: Person, id: string): "removed" | "missing" | "locked" {
    return this.#transaction(() => this.#removeEntry(person, id));
  }

  #removeEntry(person: Person, id: string): "removed" | "missing" | "locked" {
    if (this.work.isLocked(person, undefined, [id])) return "locked";
    const entry = this.entry(person, id);
    if (!entry) return "missing";
    this.#db.prepare("DELETE FROM entries WHERE id = ? AND user_id IS ?").run(id, person);
    // It may have cut recorded time in two, which can be whole again.
    this.#reopen(person, { ...entry, start: entry.start - 1, end: entry.end + 1 });
    return "removed";
  }

  /**
   * Takes back what was accepted by itself in these ranges, so it is worked out again from what was recorded.
   * Decisions a person made stay, and so does time that was submitted for review.
   */
  reopen(person: Person, ranges: readonly { actor: Actor; start: number; end: number }[]) {
    this.#transaction(() => ranges.forEach((range) => this.#reopen(person, range)));
  }

  #reopen(person: Person, { actor, start, end }: { actor: Actor; start: number; end: number }) {
    const [who, ...ids] = byActor(actor);
    const found = this.#db
      .prepare(`SELECT * FROM entries WHERE user_id IS ? AND start_at < ? AND end_at > ? AND automatic = 1 AND status = 'accepted' AND ${who}`)
      .all(person, end, start, ...ids)
      .map(toEntry);
    for (const entry of found) {
      if (this.work.isLocked(person, undefined, [entry.id])) continue;
      const { changes } = this.#db.prepare("DELETE FROM entries WHERE id = ? AND user_id IS ?").run(entry.id, person);
      // What touches it can belong to the same session.
      if (changes > 0) this.#reopen(person, { actor, start: entry.start - 1, end: entry.end + 1 });
    }
  }

  #migrate(path: string) {
    const current = Number(this.#db.prepare("PRAGMA user_version").get()?.user_version);
    if (current > migrations.length) {
      throw new Error("This database was made by a newer version of the server. Update the server first.");
    }
    // Keep a copy from before the change, in case it has to be undone.
    if (current > 0 && current < migrations.length && path !== ":memory:") {
      const copy = `${path}.before-v${migrations.length}`;
      if (!existsSync(copy)) {
        // Named once it is whole, so one that was cut off is never taken for a good copy.
        const part = `${copy}.part`;
        rmSync(part, { force: true });
        this.#db.prepare("VACUUM INTO ?").run(part);
        renameSync(part, copy);
      }
    }
    for (let version = current; version < migrations.length; version++) {
      this.#transaction(() => {
        this.#db.exec(migrations[version]!);
        this.#db.exec(`PRAGMA user_version = ${version + 1}`);
      });
    }
  }

  #transaction<T>(work: () => T): T {
    // One inside another undoes only its own part, so a change and its place in the audit log are saved together.
    const inner = this.#depth > 0;
    this.#db.exec(inner ? `SAVEPOINT inner_${this.#depth}` : "BEGIN IMMEDIATE");
    this.#depth++;
    try {
      const result = work();
      this.#db.exec(inner ? `RELEASE inner_${this.#depth - 1}` : "COMMIT");
      return result;
    } catch (error) {
      this.#db.exec(inner ? `ROLLBACK TO inner_${this.#depth - 1}; RELEASE inner_${this.#depth - 1}` : "ROLLBACK");
      throw error;
    } finally {
      this.#depth--;
    }
  }
}

function actorAndContext(row: Record<string, unknown>): { actor: Actor; context: WorkContext } {
  return {
    actor: row.agent_id === null ? { type: "person" } : { type: "agent", id: String(row.agent_id) },
    context: {
      key: String(row.context_key),
      ...(row.branch === null ? {} : { branch: String(row.branch) }),
    },
  };
}

/** Every table with a person's own rows. Events and marks belong to their devices instead. */
const PERSONAL = [
  "entries", "reviews", "plans", "project_members", "repo_ids", "idle_times", "away_limits", "calendars", "github_accounts",
  "sign_ins", "password_links", "passkeys", "recovery_codes", "authenticators", "devices",
];
const OWN_DEVICE = "device_id IN (SELECT id FROM devices WHERE user_id IS ?)";

/** A condition and its values. Without an actor, anyone's. */
const byActor = (actor?: Actor): [string, ...(string | null)[]] =>
  actor ? ["agent_id IS ?", actor.type === "agent" ? actor.id : null] : ["1"];

function toEntry(row: Record<string, unknown>): TimeEntry {
  return {
    id: String(row.id),
    status: row.status === "deleted" ? "deleted" : "accepted",
    start: Number(row.start_at),
    end: Number(row.end_at),
    timeZone: String(row.time_zone),
    corrected: row.corrected === 1,
    ...(row.automatic === 1 && { automatic: true }),
    ...linksOf(row),
    ...actorAndContext(row),
  };
}

class LastOwnerError extends Error {}

function toUser(row: Record<string, unknown>): User {
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    role: row.role as Role,
    status: row.disabled_at !== null ? "disabled" : row.password_hash === null ? "invited" : "active",
    twoFactor: row.two_factor === 1,
    createdAt: Number(row.created_at),
  };
}

function toDevice(row: Record<string, unknown>): Device {
  return {
    id: String(row.id),
    name: String(row.name),
    createdAt: Number(row.created_at),
    lastSeenAt: row.last_seen_at === null ? null : Number(row.last_seen_at),
    revokedAt: row.revoked_at === null ? null : Number(row.revoked_at),
    agent: row.agent_id === null ? null : { id: String(row.agent_id), forPerson: row.for_person === 1, expiresAt: Number(row.expires_at) },
  };
}

const toPasskey = (row: Record<string, unknown>): Passkey => ({
  id: String(row.id),
  name: String(row.name),
  site: String(row.site),
  createdAt: Number(row.created_at),
  usedAt: row.used_at === null ? null : Number(row.used_at),
});

const newToken = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;

function hash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
