import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { ActivityEvent, Actor, Mark, NewEvent, NewMark, TimeEntry, WorkContext } from "@tymora/core";

export interface Device {
  id: string;
  name: string;
  createdAt: number;
  revokedAt: number | null;
}

/** Each entry runs once, in order. Add new ones at the end; never edit an old one. */
const migrations = [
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
];

export class Store {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.#migrate();
  }

  close() {
    this.#db.close();
  }

  /** The token is returned once. Only its hash is stored. */
  createDevice(name: string): { device: Device; token: string } {
    const token = `tymora_${randomBytes(32).toString("base64url")}`;
    const device: Device = { id: randomUUID(), name, createdAt: Date.now(), revokedAt: null };
    this.#db
      .prepare("INSERT INTO devices (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)")
      .run(device.id, name, hash(token), device.createdAt);
    return { device, token };
  }

  listDevices(): Device[] {
    return this.#db
      .prepare("SELECT id, name, created_at, revoked_at FROM devices ORDER BY created_at, id")
      .all()
      .map((row) => ({
        id: String(row.id),
        name: String(row.name),
        createdAt: Number(row.created_at),
        revokedAt: row.revoked_at === null ? null : Number(row.revoked_at),
      }));
  }

  revokeDevice(id: string): boolean {
    const result = this.#db
      .prepare("UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .run(Date.now(), id);
    return result.changes > 0;
  }

  deviceIdForToken(token: string): string | undefined {
    const row = this.#db
      .prepare("SELECT id FROM devices WHERE token_hash = ? AND revoked_at IS NULL")
      .get(hash(token));
    return row ? String(row.id) : undefined;
  }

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

  eventsBetween(from: number, to: number): ActivityEvent[] {
    return this.#db
      .prepare("SELECT * FROM events WHERE at >= ? AND at <= ? ORDER BY at")
      .all(from, to)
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

  /** Saves all or none, like addEvents. */
  addMarks(deviceId: string, marks: readonly NewMark[], receivedAt: number): number {
    const insert = this.#db.prepare(
      `INSERT INTO marks (device_id, id, kind, at, received_at, time_zone, agent_id, context_key, branch, text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (device_id, id) DO NOTHING`,
    );
    return this.#transaction(() => {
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
          mark.kind === "start" ? mark.context.key : null,
          mark.kind === "start" ? (mark.context.branch ?? null) : null,
          mark.kind === "note" ? mark.text : null,
        );
        added += Number(result.changes);
      }
      return added;
    });
  }

  /** Every start and stop, since a timer may have started long before the day being read. */
  timerMarks(): Mark[] {
    return this.#marks("kind IN ('start', 'stop')");
  }

  pausesBetween(from: number, to: number): Mark[] {
    return this.#marks("kind = 'pause' AND at >= ? AND at <= ?", from, to);
  }

  notesBetween(from: number, to: number): (Mark & { kind: "note" })[] {
    return this.#marks("kind = 'note' AND at >= ? AND at < ?", from, to).filter((mark) => mark.kind === "note");
  }

  #marks(where: string, ...values: number[]): Mark[] {
    return this.#db
      .prepare(`SELECT * FROM marks WHERE ${where} ORDER BY at, rowid`)
      .all(...values)
      .map((row) => {
        const { actor, context } = actorAndContext(row);
        const shared = {
          id: `${row.device_id}:${row.id}`,
          at: Number(row.at),
          receivedAt: Number(row.received_at),
          timeZone: String(row.time_zone),
          actor,
        };
        if (row.kind === "start") return { ...shared, kind: "start", context };
        if (row.kind === "note") return { ...shared, kind: "note", text: String(row.text) };
        return { ...shared, kind: row.kind === "pause" ? "pause" : "stop" };
      });
  }

  /** Entries that share any time with the range. */
  entriesBetween(from: number, to: number): TimeEntry[] {
    return this.#db
      .prepare("SELECT * FROM entries WHERE start_at < ? AND end_at > ? ORDER BY start_at, id")
      .all(to, from)
      .map((row) => ({
        id: String(row.id),
        status: row.status === "deleted" ? "deleted" : "accepted",
        start: Number(row.start_at),
        end: Number(row.end_at),
        timeZone: String(row.time_zone),
        corrected: row.corrected === 1,
        ...actorAndContext(row),
      }));
  }

  /**
   * Adds or changes an entry and removes the ones it replaces, all or nothing.
   * Returns false, changing nothing, if it would count another entry's time twice.
   */
  putEntry(entry: TimeEntry, replaces: readonly string[], now: number): boolean {
    const agentId = entry.actor.type === "agent" ? entry.actor.id : null;
    const ignored = JSON.stringify([entry.id, ...replaces]);
    return this.#transaction(() => {
      const overlap = this.#db
        .prepare(
          `SELECT 1 FROM entries WHERE start_at < ? AND end_at > ? AND agent_id IS ?
           AND id NOT IN (SELECT value FROM json_each(?)) LIMIT 1`,
        )
        .get(entry.end, entry.start, agentId, ignored);
      if (overlap) return false;
      this.#db
        .prepare("DELETE FROM entries WHERE id <> ? AND id IN (SELECT value FROM json_each(?))")
        .run(entry.id, ignored);
      this.#db
        .prepare(
          `INSERT INTO entries (id, status, start_at, end_at, time_zone, agent_id, context_key, branch,
                                corrected, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET status = excluded.status, start_at = excluded.start_at,
             end_at = excluded.end_at, time_zone = excluded.time_zone, agent_id = excluded.agent_id,
             context_key = excluded.context_key, branch = excluded.branch,
             corrected = excluded.corrected, updated_at = excluded.updated_at`,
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
        );
      return true;
    });
  }

  removeEntry(id: string): boolean {
    return this.#db.prepare("DELETE FROM entries WHERE id = ?").run(id).changes > 0;
  }

  #migrate() {
    const current = Number(this.#db.prepare("PRAGMA user_version").get()?.user_version);
    if (current > migrations.length) {
      throw new Error("This database was made by a newer version of the server. Update the server first.");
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

function hash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
