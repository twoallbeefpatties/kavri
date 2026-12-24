import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { backUp, copyBackup } from "./backup.js";
import { acceptRecorded } from "./drafts.js";
import type { Store } from "./store.js";
import { deleteOldActivity } from "./retention.js";

const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
/** Only files with exactly these names are ever removed, so others can share the folder. */
const NAME = /^kavri-(\d{4}-\d{2}-\d{2})\.(sqlite|backup)(\.part)?$/;

export interface BackupStatus {
  /** Off when none are kept. */
  on: boolean;
  encrypted: boolean;
  keep: number;
  count: number;
  /** When the newest one was finished. */
  last: number | null;
  /** The newest try did not work. */
  failed: boolean;
  /** The second folder, or null when none is set. */
  copy: { last: number | null; failed: boolean; sameDisk: boolean } | null;
}

export interface DailyOptions {
  store: Store;
  /** The database file. */
  path: string;
  folder: string;
  /** A second folder, kept on another disk or computer. Each finished backup is copied there. */
  copyTo?: string | undefined;
  keep: number;
  password?: string | undefined;
  now?: () => number;
  log?: { info: (message: string) => void; error: (error: unknown, message: string) => void };
}

/** What the server does by itself: accepting recorded time, then once a day a backup and removing activity that people chose not to keep. */
export class Daily {
  readonly #options: DailyOptions;
  #timer: NodeJS.Timeout | undefined;
  #working: Promise<void> | undefined;
  #failed = false;
  #copyFailed = false;
  #cleaned = "";
  #accepted = "";

  constructor(options: DailyOptions) {
    this.#options = options;
  }

  /** Looks every hour, so a computer that was off or asleep catches up. */
  start() {
    void this.run();
    this.#timer = setInterval(() => void this.run(), HOUR);
    this.#timer.unref();
  }

  async stop() {
    clearInterval(this.#timer);
    await this.#working;
  }

  /** Does whatever is still to do today. Never throws. */
  run(): Promise<void> {
    this.#working ??= this.#run().finally(() => (this.#working = undefined));
    return this.#working;
  }

  async #run() {
    const { store, log, now = Date.now } = this.#options;
    const today = new Date(now()).toISOString().slice(0, 10);
    try {
      // Once a day it looks at everything, for time that arrived late.
      const from = this.#accepted === today ? now() - WEEK : 0;
      for (const { id } of store.users()) acceptRecorded(store, id, from, now(), now());
      this.#accepted = today;
    } catch (error) {
      log?.error(error, "Recorded time could not be accepted. It is tried again in an hour");
    }
    try {
      await this.#backUp(today);
      this.#failed = false;
    } catch (error) {
      this.#failed = true;
      log?.error(error, "The daily backup failed. It is tried again in an hour");
      // Nothing is deleted for good on a day without a backup.
      return;
    }
    try {
      await this.#copy();
      this.#copyFailed = false;
    } catch (error) {
      this.#copyFailed = true;
      log?.error(error, "The backup could not be copied to the second folder. It is tried again in an hour");
      // Someone who asked for a copy does not count the first folder as safe enough to delete anything for good.
      return;
    }
    if (this.#cleaned === today) return;
    try {
      const removed = deleteOldActivity(store, now());
      this.#cleaned = today;
      if (removed > 0) log?.info(`Deleted ${removed} old activity records that people chose not to keep`);
    } catch (error) {
      log?.error(error, "Old activity could not be deleted. It is tried again in an hour");
    }
  }

  async #backUp(today: string) {
    const { path, folder, keep, password, log } = this.#options;
    if (keep === 0) return;
    mkdirSync(folder, { recursive: true });
    if (!filesIn(folder).some(({ day }) => day === today)) {
      await backUp(path, join(folder, `kavri-${today}.${password ? "backup" : "sqlite"}`), password);
      log?.info(`Made the backup for ${today}`);
    }
    prune(folder, keep);
  }

  /**
   * Copies every backup that is not in the second folder yet, so days when it could not be reached are caught up on.
   * The folder is never made here: if its disk is not mounted, a new folder would only look like a copy.
   */
  async #copy() {
    const { folder, copyTo, keep, log } = this.#options;
    if (keep === 0 || !copyTo) return;
    const there = new Set(filesIn(copyTo).map(({ name }) => name));
    for (const { name } of filesIn(folder).reverse()) {
      if (there.has(name)) continue;
      await copyBackup(join(folder, name), join(copyTo, name));
      log?.info(`Copied ${name} to the second folder`);
    }
    prune(copyTo, keep);
  }

  status(): BackupStatus {
    const { folder, keep, password } = this.#options;
    const about = { on: keep > 0, encrypted: Boolean(password), keep, copy: this.#copyStatus() };
    try {
      return { ...about, count: filesIn(folder).length, last: newestIn(folder), failed: this.#failed };
    } catch {
      // The folder is missing or cannot be read. The log has the reason.
      return { ...about, count: 0, last: null, failed: about.on && this.#failed };
    }
  }
  #copyStatus(): BackupStatus["copy"] {
    const { folder, copyTo, keep } = this.#options;
    if (keep === 0 || !copyTo) return null;
    try {
      // Only a hint: folders on one disk can also report different numbers.
      return { last: newestIn(copyTo), failed: this.#copyFailed, sameDisk: statSync(folder).dev === statSync(copyTo).dev };
    } catch {
      return { last: null, failed: true, sameDisk: false };
    }
  }
}

/** Finished backups, newest first. */
export function filesIn(folder: string) {
  return readdirSync(folder)
    .flatMap((name) => {
      const found = NAME.exec(name);
      return found && !found[3] ? [{ name, day: found[1]! }] : [];
    })
    .sort((a, b) => b.day.localeCompare(a.day));
}

/** When the newest backup was finished. */
function newestIn(folder: string): number | null {
  const [newest] = filesIn(folder);
  return newest ? Math.floor(statSync(join(folder, newest.name)).mtimeMs) : null;
}

/** Removes all but the newest, and halves left by a try that was cut off. */
function prune(folder: string, keep: number) {
  for (const { name } of filesIn(folder).slice(keep)) rmSync(join(folder, name), { force: true });
  for (const name of readdirSync(folder)) if (NAME.exec(name)?.[3]) rmSync(join(folder, name), { force: true });
}
