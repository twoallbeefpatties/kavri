import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { defaultSessionOptions, type ActivityEvent, type Actor, type Commit, type Mark, type NewEvent, type NewMark, type PresenceMark, type TimeEntry, type WorkContext } from "@kavri/core";
import { cleanEmail, type Role } from "./access.js";
import type { Caller } from "./http.js";
import { cleanCode, newRecoveryCodes, newSecret, stepOf } from "./two-factor.js";
import { Repos } from "./repos.js";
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
];

const USERS = `SELECT users.*, EXISTS (SELECT 1 FROM authenticators
  WHERE authenticators.user_id = users.id AND confirmed_at IS NOT NULL) AS two_factor FROM users`;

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
  /** Which names are probably the same repo. */
  readonly repos: Repos;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.#migrate(path);
    this.work = new Work(this.#db, (work) => this.#transaction(work));
    this.repos = new Repos(this.#db);
  }

  close() {
    this.#db.close();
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

  /** Turning an account off ends its sign-ins and stops its devices, and keeps its time. */
  changeUser(id: string, changes: { role?: Role; disabled?: boolean }, now: number): "changed" | "missing" | "last_owner" {
    const before = this.user(id);
    if (!before) return "missing";
    try {
      this.#transaction(() => {
        if (changes.role) this.#db.prepare("UPDATE users SET role = ? WHERE id = ?").run(changes.role, id);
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
      if (user) this.#setPassword(user.id, passwordHash);
      return user;
    });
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
  callerForSignIn(token: string, now: number): { caller: Caller; renewed: boolean } | undefined {
    const key = hash(token);
    const row = this.#db
      .prepare(
        `SELECT users.id, users.role, sign_ins.used_at, devices.id AS device_id FROM sign_ins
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
      .run(userId, secret);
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
    const step = row && stepOf(String(row.secret), cleanCode(code), now, Number(row.last_step));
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
  createDevice(name: string, person: Person = null): { device: Device; token: string } {
    const token = newToken("kavri");
    const device: Device = { id: randomUUID(), name, createdAt: Date.now(), lastSeenAt: null, revokedAt: null };
    this.#db
      .prepare("INSERT INTO devices (id, name, token_hash, created_at, user_id) VALUES (?, ?, ?, ?, ?)")
      .run(device.id, name, hash(token), device.createdAt, person);
    return { device, token };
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
  revokeDevice(id: string, person?: Person): boolean {
    const mine = person === undefined ? "" : "AND user_id IS ?";
    return (
      this.#db
        .prepare(`UPDATE devices SET revoked_at = ? WHERE id = ? AND kind = 'client' AND revoked_at IS NULL ${mine}`)
        .run(Date.now(), id, ...(person === undefined ? [] : [person])).changes > 0
    );
  }

  callerForDevice(token: string, now: number): Caller | undefined {
    const row = this.#db
      .prepare(
        `SELECT devices.id, devices.user_id, devices.last_seen_at, users.role FROM devices
         LEFT JOIN users ON users.id = devices.user_id
         WHERE token_hash = ? AND revoked_at IS NULL AND users.disabled_at IS NULL`,
      )
      .get(hash(token));
    if (!row) return undefined;
    if (Number(row.last_seen_at ?? 0) < now - MINUTE) {
      this.#db.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?").run(now, String(row.id));
    }
    return {
      deviceId: String(row.id),
      userId: row.user_id === null ? null : String(row.user_id),
      role: row.role === null ? null : (row.role as Role),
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
      `INSERT INTO marks (device_id, id, kind, at, received_at, time_zone, agent_id, context_key, branch, text, task_id, target)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (device_id, id) DO NOTHING`,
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

  /** When devices saw their last input before a break, and when it came back. */
  presenceBetween(person: Person, from: number, to: number): PresenceMark[] {
    return this.#marks(person, "marks.kind IN ('away', 'back') AND at >= ? AND at <= ?", from, to).filter(
      (mark): mark is Mark & { kind: "away" | "back" } => mark.kind === "away" || mark.kind === "back",
    );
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
        return { ...shared, kind: row.kind as "stop" | "pause" | "away" | "back" };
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
    this.#db.prepare(`DELETE FROM marks WHERE kind IN ('pause', 'away', 'back') AND at >= ? AND at <= ? AND ${OWN_DEVICE}`).run(from, to, person);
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
      person: { id, email, name, role, createdAt, ...this.work.hours(person)[0], idleTimes: this.limits("idle_times", person), awayLimits: this.limits("away_limits", person), keepActivityDays: this.keepActivityDays(person) },
      devices: this.#db.prepare("SELECT * FROM devices WHERE user_id = ? ORDER BY created_at, id").all(person).map(toDevice),
      entries: this.entriesBetween(person, 0, all),
      activity: this.eventsBetween(person, 0, all),
      marks: this.#marks(person, "1 = 1"),
      repos: this.repos.of(person),
      reviews: this.work.reviews({ id: person, reviewer: false }, "", "9"),
      plans: this.work.plans(person, "", "9"),
      timeOff: this.work.timeOff(person),
      clients: this.work.clients(),
      projects: this.work.projects(),
      tasks: this.work.tasks(),
      workTypes: this.work.workTypes(),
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
      if (!existsSync(copy)) this.#db.prepare("VACUUM INTO ?").run(copy);
    }
    for (let version = current; version < migrations.length; version++) {
      this.#transaction(() => {
        this.#db.exec(migrations[version]!);
        this.#db.exec(`PRAGMA user_version = ${version + 1}`);
      });
    }
  }

  #transaction<T>(work: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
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
  };
}

const newToken = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;

function hash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
