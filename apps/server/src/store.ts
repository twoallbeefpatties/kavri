import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { ActivityEvent } from "@tymora/core";

export interface Device {
  id: string;
  name: string;
  createdAt: number;
  revokedAt: number | null;
}

/** An event as a client sends it. The server fills in the device and arrival time. */
export type NewEvent = Omit<ActivityEvent, "deviceId" | "receivedAt">;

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
        actor: row.agent_id === null ? { type: "person" } : { type: "agent", id: String(row.agent_id) },
        context: {
          key: String(row.context_key),
          ...(row.branch === null ? {} : { branch: String(row.branch) }),
        },
      }));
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

function hash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
