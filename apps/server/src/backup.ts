import { createHash, randomUUID } from "node:crypto";
import { closeSync, copyFileSync, createReadStream, createWriteStream, existsSync, fsyncSync, mkdtempSync, openSync, readSync, renameSync, rmSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Readable, Writable } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import { isSealed, seal, unseal } from "./seal.js";
import { migrations } from "./store.js";

/** Something the person can act on, so only the message is shown. */
export class BackupError extends Error {}

const COUNTED = ["users", "devices", "events", "marks", "entries"] as const;
export type Counts = Record<(typeof COUNTED)[number], number>;

/**
 * Copies the database, which may be in use, into one file or stream. Sign-ins, password links, and
 * GitHub tokens are left out, so a stolen or restored backup cannot bring one back to life. With a password, it is encrypted.
 */
export async function backUp(path: string, to: string | Writable, password?: string): Promise<Counts> {
  if (!existsSync(path)) throw new BackupError(`There is no database at ${path}`);
  if (typeof to === "string" && existsSync(to)) throw new BackupError(`${to} already exists. Choose another name.`);
  const copy = `${path}.backup-${randomUUID()}`;
  try {
    const live = new DatabaseSync(path, { timeout: 5000 });
    try {
      live.prepare("VACUUM INTO ?").run(copy);
    } finally {
      live.close();
    }
    const counts = withDatabase(copy, (db) => {
      // Overwrites what is deleted, so it is not left in the file.
      db.exec("PRAGMA secure_delete = ON");
      for (const table of ["sign_ins", "password_links", "github_accounts"]) if (hasTable(db, table)) db.exec(`DELETE FROM ${table}`);
      return check(db);
    });
    if (typeof to === "string") {
      // Copied under another name first, so a full disk never leaves half a backup that looks whole.
      const part = `${to}.part`;
      try {
        if (password) {
          const file = createWriteStream(part, { mode: 0o600 });
          await seal(copy, file, password);
          file.end();
          await finished(file);
        } else copyFileSync(copy, part);
        flush(part);
        renameSync(part, to);
      } finally {
        rmSync(part, { force: true });
      }
    } else if (password) await seal(copy, to, password);
    else await pipeline(createReadStream(copy), to, { end: false });
    return counts;
  } finally {
    rmSync(copy, { force: true });
  }
}

/** Copies a finished backup, which may go to a slow or unreliable disk. Never leaves half of one that looks whole. */
export async function copyBackup(from: string, to: string) {
  const part = `${to}.part`;
  try {
    await copyFile(from, part);
    flush(part);
    if ((await digest(part)) !== (await digest(from))) throw new Error(`${to} did not arrive whole`);
    renameSync(part, to);
  } finally {
    rmSync(part, { force: true });
  }
}

async function digest(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/**
 * Puts a backup in place of the database, once it has been checked. The old database is kept.
 * Returns what the backup holds, and where the old database is now.
 * @param passwords any of which may be the backup's
 */
export async function restore(path: string, from: Readable, now: Date, passwords: readonly string[] = []): Promise<{ counts: Counts; kept?: string }> {
  const incoming = `${path}.restore-${randomUUID()}`;
  const sealed = `${incoming}.sealed`;
  try {
    await pipeline(from, createWriteStream(incoming, { mode: 0o600 }));
    if (isSealed(incoming)) {
      if (passwords.length === 0) throw new BackupError("That backup is encrypted. Set KAVRI_BACKUP_PASSWORD to its password, or KAVRI_SECRET_KEY if it had none. Nothing was changed.");
      renameSync(incoming, sealed);
      let opened = false;
      for (const password of passwords) opened ||= await unseal(sealed, incoming, password);
      if (!opened) {
        throw new BackupError("KAVRI_BACKUP_PASSWORD or KAVRI_SECRET_KEY is not that backup's password, or the file is damaged. Nothing was changed.");
      }
    }
    if (!startsLikeDatabase(incoming)) throw new BackupError("That is not a Kavri backup. Nothing was changed.");
    const counts = withDatabase(incoming, check);
    flush(incoming);
    if (!existsSync(path)) {
      // Left over from a database that is gone. SQLite would add it to the new one.
      for (const end of ["-wal", "-shm", "-journal"]) rmSync(`${path}${end}`, { force: true });
      renameSync(incoming, path);
      return { counts };
    }
    settle(path);
    const kept = `${path}.before-restore-${now.toISOString().replace(/[:.]/g, "-")}`;
    copyFileSync(path, kept);
    flush(kept);
    renameSync(incoming, path);
    return { counts, kept };
  } finally {
    for (const end of ["", "-wal", "-shm", "-journal", ".sealed"]) rmSync(`${incoming}${end}`, { force: true });
  }
}

/**
 * Restores a backup beside the database, brings it up to date, and deletes it again. The real database is never opened.
 * @param upgrade opens the database at a path as the server would, and closes it
 */
export async function tryRestore(path: string, from: Readable, now: Date, passwords: readonly string[], upgrade: (path: string) => void): Promise<{ counts: Counts; newest: number | null }> {
  const folder = mkdtempSync(`${path}.check-`);
  try {
    const copy = join(folder, "kavri.sqlite");
    const { counts } = await restore(copy, from, now, passwords);
    upgrade(copy);
    return withDatabase(copy, (db) => {
      const after = check(db);
      for (const table of COUNTED) {
        if (after[table] < counts[table]) throw new BackupError(`Updating that backup lost some of its ${table}. Keep it, and do not restore it with this version.`);
      }
      const newest = db.prepare("SELECT MAX(at) AS at FROM (SELECT MAX(at) AS at FROM events UNION ALL SELECT MAX(at) FROM marks UNION ALL SELECT MAX(end_at) FROM entries)").get()?.at;
      return { counts, newest: newest == null ? null : Number(newest) };
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Kavri was called Tymora until December 2026. Renames a database from then, and returns true if there was one. */
export function useOldName(path: string): boolean {
  const old = join(dirname(path), "tymora.sqlite");
  if (basename(path) !== "kavri.sqlite" || existsSync(path) || !existsSync(old)) return false;
  try {
    settle(old);
  } catch {
    throw new BackupError(`${old} is in use or damaged. Stop the old server, then try again. Nothing was changed.`);
  }
  renameSync(old, path);
  return true;
}

/** Writes everything into the main file. SQLite allows it only when no other program has the database open. */
function settle(path: string) {
  try {
    withDatabase(path, (db) => db.exec("PRAGMA journal_mode = DELETE"), 0);
  } catch (error) {
    if (/locked|busy/i.test(error instanceof Error ? error.message : "")) {
      throw new BackupError("The server is running. Stop it first, then restore. Nothing was changed.");
    }
    // A damaged database is a good reason to restore. It is kept as it is, so nothing more is lost.
    if (["-wal", "-journal"].some((end) => existsSync(`${path}${end}`))) {
      throw new BackupError(`The database at ${path} cannot be read. Move it and its -wal file away, then restore again.`);
    }
  }
}

function check(db: DatabaseSync): Counts {
  const no = (why: string) => new BackupError(`${why} Nothing was changed.`);
  try {
    db.exec("PRAGMA journal_mode = DELETE");
    const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
    if (version < 1 || !["devices", "events"].every((table) => hasTable(db, table))) throw no("That is not a Kavri backup.");
    if (version > migrations.length) throw no("That backup was made by a newer version of the server. Update this one first.");
    const sound = db.prepare("PRAGMA integrity_check").get()?.integrity_check === "ok";
    if (!sound || db.prepare("PRAGMA foreign_key_check").get()) throw no("That backup is damaged.");
    const counts = COUNTED.map((table) => [table, hasTable(db, table) ? Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n) : 0]);
    return Object.fromEntries(counts) as Counts;
  } catch (error) {
    throw error instanceof BackupError ? error : no("That backup is damaged.");
  }
}

function hasTable(db: DatabaseSync, name: string) {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

function withDatabase<T>(path: string, use: (db: DatabaseSync) => T, timeout = 5000): T {
  const db = new DatabaseSync(path, { timeout });
  try {
    return use(db);
  } finally {
    db.close();
  }
}

function startsLikeDatabase(path: string): boolean {
  const file = openSync(path, "r");
  try {
    const start = Buffer.alloc(16);
    readSync(file, start, 0, 16, 0);
    return start.toString("latin1") === "SQLite format 3\0";
  } finally {
    closeSync(file);
  }
}

function flush(path: string) {
  const file = openSync(path, "r+");
  try {
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}
