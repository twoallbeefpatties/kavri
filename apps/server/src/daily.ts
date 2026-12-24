import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { backUp } from "./backup.js";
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
}

export interface DailyOptions {
  store: Store;
  /** The database file. */
  path: string;
  folder: string;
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
    if (!this.#files().some(({ day }) => day === today)) {
      await backUp(path, join(folder, `kavri-${today}.${password ? "backup" : "sqlite"}`), password);
      log?.info(`Made the backup for ${today}`);
    }
    for (const { name } of this.#files().slice(keep)) rmSync(join(folder, name), { force: true });
    for (const name of readdirSync(folder)) if (NAME.exec(name)?.[3]) rmSync(join(folder, name), { force: true });
  }

  /** Finished backups, newest first. */
  #files() {
    return readdirSync(this.#options.folder)
      .flatMap((name) => {
        const found = NAME.exec(name);
        return found && !found[3] ? [{ name, day: found[1]! }] : [];
      })
      .sort((a, b) => b.day.localeCompare(a.day));
  }

  status(): BackupStatus {
    const { folder, keep, password } = this.#options;
    const about = { on: keep > 0, encrypted: Boolean(password), keep };
    try {
      const files = this.#files();
      return { ...about, count: files.length, last: files[0] ? Math.floor(statSync(join(folder, files[0].name)).mtimeMs) : null, failed: this.#failed };
    } catch {
      // The folder is missing or cannot be read. The log has the reason.
      return { ...about, count: 0, last: null, failed: about.on && this.#failed };
    }
  }
}
