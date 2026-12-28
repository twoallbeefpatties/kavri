import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backUp, restore, tryRestore, useOldName } from "../src/backup.js";
import { Daily, type DailyOptions } from "../src/daily.js";
import { migrations, Store } from "../src/store.js";

const NOW = new Date("2026-01-05T15:00:00Z");
/** The secrets are encrypted. Everything else opens without a key. */
const KEYS = { key: "a".repeat(64) };
let folder: string;
let live: string;
let saved: string;
let store: Store;

const addTime = (id: string) =>
  store.addEvents(store.createDevice(id).device.id, [{ id, at: 1, timeZone: "UTC", actor: { type: "person" }, context: { key: "app" } }], 2);
const devices = (path = live) => {
  const opened = new Store(path);
  const names = opened.listDevices().map(({ name }) => name).sort();
  opened.close();
  return names;
};
const from = (path: string) => Readable.from([readFileSync(path)]);

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "kavri-backup-"));
  live = join(folder, "live.sqlite");
  saved = join(folder, "saved.sqlite");
  store = new Store(live, KEYS);
  addTime("before");
});
afterEach(() => {
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

it("backs up while the server runs, and brings that moment back", async () => {
  expect(await backUp(live, saved)).toEqual({ users: 0, devices: 1, events: 1, marks: 0, entries: 0 });
  addTime("after");
  store.close();
  const { counts, kept } = await restore(live, from(saved), NOW);
  expect(counts.events).toBe(1);
  expect(devices()).toEqual(["before"]);
  expect(devices(kept)).toEqual(["after", "before"]);
  expect(readdirSync(folder).filter((name) => /restore-[0-9a-f]{8}-|backup-|part$/.test(name))).toEqual([]);
  store = new Store(live, KEYS);
});

it("sends the same backup to a stream", async () => {
  const parts: Buffer[] = [];
  await backUp(live, new Writable({ write: (part, _encoding, done) => (parts.push(part), done()) }));
  writeFileSync(saved, Buffer.concat(parts));
  expect(devices(saved)).toEqual(["before"]);
});

it("tries a backup without touching the database, and leaves nothing behind", async () => {
  await backUp(live, saved, "a long password");
  const before = readdirSync(folder).sort();
  const upgrade = (path: string) => new Store(path).close();
  expect(await tryRestore(live, from(saved), NOW, ["a long password"], upgrade)).toEqual({ counts: { users: 0, devices: 1, events: 1, marks: 0, entries: 0 }, newest: 1 });
  await expect(tryRestore(live, from(saved), NOW, ["another password"], upgrade)).rejects.toThrow("not that backup's password");
  writeFileSync(saved, readFileSync(saved).subarray(0, 5000));
  await expect(tryRestore(live, from(saved), NOW, ["a long password"], upgrade)).rejects.toThrow("damaged");
  expect(readdirSync(folder).sort()).toEqual(before);
  expect(store.listDevices()).toHaveLength(1);
});

it("leaves out sign-ins and password links", async () => {
  const user = store.createUser({ name: "Zach", email: "z@example.com", role: "owner", passwordHash: "x" }, 1)!;
  store.signIn(user.id, 1);
  store.createPasswordLink(user.id, 1);
  store.setGithub(user.id, { token: "secret", login: "z" });
  await backUp(live, saved);
  const copy = new DatabaseSync(saved);
  for (const table of ["sign_ins", "password_links", "github_accounts"]) expect(copy.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
  copy.close();
});

it("does not restore while the server is running", async () => {
  await backUp(live, saved);
  addTime("after");
  await expect(restore(live, from(saved), NOW)).rejects.toThrow("The server is running");
  expect(store.listDevices()).toHaveLength(2);
});

it("changes nothing when the backup is not a good one", async () => {
  const newer = join(folder, "newer.sqlite");
  await backUp(live, newer);
  const db = new DatabaseSync(newer);
  db.exec(`PRAGMA user_version = ${migrations.length + 1}`);
  db.close();
  const other = join(folder, "other.sqlite");
  const empty = new DatabaseSync(other);
  empty.exec("CREATE TABLE t (x); PRAGMA user_version = 1");
  empty.close();
  await backUp(live, saved);
  store.close();
  const whole = readFileSync(saved);
  for (const [bytes, why] of [
    [readFileSync(newer), "newer version"],
    [readFileSync(other), "not a Kavri backup"],
    [Buffer.from("hello"), "not a Kavri backup"],
    [Buffer.alloc(0), "not a Kavri backup"],
    [whole.subarray(0, whole.length - 8192), "damaged"],
  ] as const) {
    await expect(restore(live, Readable.from([bytes]), NOW)).rejects.toThrow(why);
  }
  expect(devices()).toEqual(["before"]);
  store = new Store(live, KEYS);
});

it("restores where there is no database, and an older backup is brought up to date", async () => {
  const older = new DatabaseSync(saved);
  for (const step of migrations.slice(0, 3)) older.exec(step);
  older.exec("PRAGMA user_version = 3; INSERT INTO devices VALUES ('d', 'old laptop', 'x', 1, NULL)");
  older.close();
  const fresh = join(folder, "new.sqlite");
  writeFileSync(`${fresh}-wal`, "left over");
  expect(await restore(fresh, from(saved), NOW)).toMatchObject({ counts: { devices: 1, entries: 0 } });
  expect(devices(fresh)).toEqual(["old laptop"]);
});

it("never writes over a file", async () => {
  writeFileSync(saved, "keep me");
  await expect(backUp(live, saved)).rejects.toThrow("already exists");
  await expect(backUp(join(folder, "missing.sqlite"), "x")).rejects.toThrow("There is no database");
  expect(readFileSync(saved, "utf8")).toBe("keep me");
  expect(existsSync(join(folder, "missing.sqlite"))).toBe(false);
});

const SECRET = "a long backup password";

it("encrypts with a password, and refuses a wrong one or a changed file", async () => {
  await backUp(live, saved, SECRET);
  const bytes = readFileSync(saved);
  expect(bytes.includes("SQLite format 3")).toBe(false);
  expect(bytes.includes("before")).toBe(false);
  store.close();
  const was = readFileSync(live);
  await expect(restore(live, from(saved), NOW)).rejects.toThrow("encrypted");
  await expect(restore(live, from(saved), NOW, ["not the password"])).rejects.toThrow("Nothing was changed");
  for (const at of [20, 60, bytes.length - 1]) {
    const changed = Buffer.from(bytes);
    changed[at]! ^= 1;
    await expect(restore(live, Readable.from([changed]), NOW, [SECRET])).rejects.toThrow("damaged");
  }
  await expect(restore(live, Readable.from([bytes.subarray(0, -40)]), NOW, [SECRET])).rejects.toThrow("damaged");
  expect(readFileSync(live).equals(was)).toBe(true);
  expect((await restore(live, from(saved), NOW, [SECRET])).counts.events).toBe(1);
  expect(readdirSync(folder).filter((name) => /sealed|part$|restore-[0-9a-f]{8}-/.test(name))).toEqual([]);
  store = new Store(live, KEYS);
});

it("encrypts the same way to a stream", async () => {
  const parts: Buffer[] = [];
  await backUp(live, new Writable({ write: (part, _encoding, done) => (parts.push(part), done()) }), SECRET);
  store.close();
  expect((await restore(live, Readable.from([Buffer.concat(parts)]), NOW, [SECRET])).counts.devices).toBe(1);
  store = new Store(live, KEYS);
});

describe("every day", () => {
  const DAY = 86_400_000;
  let now: number;
  let backups: string;
  const daily = (options: Partial<DailyOptions> = {}) => new Daily({ store, path: live, folder: backups, keep: 3, now: () => now, ...options });
  beforeEach(() => {
    now = NOW.getTime();
    backups = join(folder, "backups");
  });

  it("makes one backup a day, keeps the newest, and leaves other files alone", async () => {
    const job = daily();
    await job.run();
    await job.run();
    writeFileSync(join(backups, "notes.txt"), "mine");
    writeFileSync(join(backups, "kavri-2020-01-01.sqlite.old"), "mine");
    writeFileSync(join(backups, "kavri-2026-01-01.sqlite.part"), "half");
    expect(job.status()).toMatchObject({ on: true, encrypted: false, keep: 3, count: 1, failed: false });
    for (let i = 0; i < 4; i++) {
      now += DAY;
      await job.run();
    }
    expect(readdirSync(backups).sort()).toEqual([
      "kavri-2020-01-01.sqlite.old", "kavri-2026-01-07.sqlite", "kavri-2026-01-08.sqlite", "kavri-2026-01-09.sqlite", "notes.txt",
    ]);
    expect(devices(join(backups, "kavri-2026-01-09.sqlite"))).toEqual(["before"]);
  });

  it("says when it fails, deletes nothing that day, and then catches up", async () => {
    const user = store.createUser({ name: "Z", email: "z@x", role: "owner", passwordHash: "x" }, 1)!;
    store.setKeepActivityDays(user.id, 7);
    writeFileSync(backups, "a file in the way");
    const job = daily({ password: SECRET });
    await job.run();
    expect(job.status()).toMatchObject({ count: 0, last: null, failed: true });
    expect(store.eventsBetween(user.id, 0, 10)).toHaveLength(1);
    rmSync(backups);
    await job.run();
    expect(job.status()).toMatchObject({ count: 1, encrypted: true, failed: false });
    expect(store.eventsBetween(user.id, 0, 10)).toHaveLength(0);
  });

  it("copies each one to a second folder, catches up, and restores from the copy alone", async () => {
    const copies = join(folder, "elsewhere");
    const job = daily({ copyTo: copies, password: SECRET });
    // Its disk is not there yet. It must not be made up.
    await job.run();
    expect(existsSync(copies)).toBe(false);
    expect(job.status()).toMatchObject({ count: 1, failed: false, copy: { last: null, failed: true } });
    mkdirSync(copies);
    writeFileSync(join(copies, "notes.txt"), "mine");
    writeFileSync(join(copies, "kavri-2026-01-01.backup.part"), "half");
    for (let i = 0; i < 4; i++) {
      now += DAY;
      await job.run();
    }
    expect(job.status()).toMatchObject({ failed: false, copy: { failed: false, sameDisk: true } });
    expect(job.status().copy!.last).toBeGreaterThan(0);
    expect(readdirSync(copies).sort()).toEqual(["kavri-2026-01-07.backup", "kavri-2026-01-08.backup", "kavri-2026-01-09.backup", "notes.txt"]);
    // The first computer is gone.
    rmSync(backups, { recursive: true });
    const elsewhere = join(folder, "new.sqlite");
    await restore(elsewhere, from(join(copies, "kavri-2026-01-09.backup")), NOW, [SECRET]);
    expect(devices(elsewhere)).toEqual(["before"]);
  });

  it("deletes nothing on a day that the copy failed", async () => {
    const user = store.createUser({ name: "Z", email: "z@x", role: "owner", passwordHash: "x" }, 1)!;
    store.setKeepActivityDays(user.id, 7);
    const copies = join(folder, "elsewhere");
    const job = daily({ copyTo: copies });
    await job.run();
    expect(store.eventsBetween(user.id, 0, 10)).toHaveLength(1);
    mkdirSync(copies);
    await job.run();
    expect(store.eventsBetween(user.id, 0, 10)).toHaveLength(0);
  });

  it("can be turned off", async () => {
    await daily({ keep: 0 }).run();
    expect(existsSync(backups)).toBe(false);
  });
});

it("takes over a database from when Kavri was called Tymora, but not one in use", () => {
  const old = join(folder, "tymora.sqlite");
  const named = join(folder, "kavri.sqlite");
  const before = new Store(old);
  before.createDevice("old laptop");
  expect(() => useOldName(named)).toThrow("Nothing was changed");
  before.close();
  expect(useOldName(named)).toBe(true);
  expect(existsSync(old)).toBe(false);
  expect(devices(named)).toEqual(["old laptop"]);
  // One that is already there is never replaced.
  new Store(old).close();
  expect(useOldName(named)).toBe(false);
  expect(devices(named)).toEqual(["old laptop"]);
});
