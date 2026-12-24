import type { NewEvent, NewMark, Queue } from "@kavri/core";
import type { Site } from "./sites.js";
import { newWatched, type Watched } from "./watch.js";

export type Problem = "unauthorized" | "unavailable";

/** Everything the extension keeps, on this computer only. */
export interface Saved {
  server?: { url: string; token: string } | undefined;
  sites: Site[];
  watched: Watched;
  events: NewEvent[];
  marks: NewMark[];
  /** How many records the server will never take. */
  refused: number;
  /** What the server last said about this person. Unknown until it answers. */
  idleMinutes?: number | undefined;
  awayMinutes?: number | undefined;
  takesStops: boolean;
  askedAt: number;
  /** The server's release, if it said. */
  serverRelease?: string | undefined;
  problem?: Problem | undefined;
  /** How far this computer's clock is ahead of the server's. */
  clockAhead: number;
}

const empty: Saved = { sites: [], watched: newWatched, events: [], marks: [], refused: 0, takesStops: false, askedAt: 0, clockAhead: 0 };

/** The part of chrome.storage.local that is used, so tests can have their own. */
export interface Area {
  get(keys: null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
}

/** One change at a time, each saved whole, so stopping the worker halfway loses and repeats nothing. */
export class Storage {
  readonly #area: Area;
  #last: Promise<unknown> = Promise.resolve();

  constructor(area: Area) {
    this.#area = area;
  }

  async read(): Promise<Saved> {
    return { ...empty, ...(await this.#area.get(null)) };
  }

  /** Never wait for the network in here: every other change waits for this one. */
  change(work: (saved: Saved) => Promise<Partial<Saved> | void> | Partial<Saved> | void): Promise<void> {
    const next = this.#last.then(async () => {
      const change = await work(await this.read());
      if (!change) return;
      const entries = Object.entries(change);
      const gone = entries.filter(([, value]) => value === undefined).map(([key]) => key);
      const kept = entries.filter(([, value]) => value !== undefined);
      if (kept.length > 0) await this.#area.set(Object.fromEntries(kept));
      if (gone.length > 0) await this.#area.remove(gone);
    });
    // One change that fails must not stop the ones after it.
    this.#last = next.catch(() => {});
    return next;
  }

  queue(kind: "events" | "marks"): Queue<{ id: string }> {
    const without = (saved: Saved, items: readonly { id: string }[]) => {
      const ids = new Set(items.map(({ id }) => id));
      return { [kind]: (saved[kind] as { id: string }[]).filter(({ id }) => !ids.has(id)) } as Partial<Saved>;
    };
    return {
      peek: async (limit) => (await this.read())[kind].slice(0, limit),
      remove: (items) => this.change((saved) => without(saved, items)),
      setAside: (item) => this.change((saved) => ({ ...without(saved, [item]), refused: saved.refused + 1 })),
    };
  }
}
