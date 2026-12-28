import type { NewEvent, NewMark, Queue } from "@kavri/core";
import type { Held } from "./gaps.js";
import type { Site } from "./sites.js";
import type { Sealed } from "./vault.js";
import { newWatched, type Watched } from "./watch.js";

export type Problem = "unauthorized" | "unavailable";

/** Everything the extension keeps, on this computer only. */
export interface Saved {
  /** The token is encrypted. Version 0.2 and older kept it as it is, until `worker.ts` finds it. */
  server?: { url: string; sealed: Sealed; token?: undefined } | { url: string; token: string; sealed?: undefined } | undefined;
  sites: Site[];
  /** Only timers count. Nothing is recorded by itself. */
  manual: boolean;
  asksGaps: boolean;
  suggestsTasks: boolean;
  watched: Watched;
  events: NewEvent[];
  marks: NewMark[];
  /** The last answer about a gap, while it can be taken back. */
  held?: Held | undefined;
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

const empty: Saved = { sites: [], manual: false, asksGaps: true, suggestsTasks: true, watched: newWatched, events: [], marks: [], refused: 0, takesStops: false, askedAt: 0, clockAhead: 0 };

/** The part of chrome.storage.local that is used, so tests can have their own. */
export interface Area {
  get(keys: null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
}

/** What tells about the person's work. It is encrypted, and version 0.2 and older kept it as it is. */
const PRIVATE = ["sites", "watched", "events", "marks", "held"] as const;

/** `vault.ts`, or something simpler in tests. */
export interface Vault {
  seal(text: string): Promise<Sealed>;
  unseal(sealed: Sealed): Promise<string | undefined>;
}

/** One change at a time, each saved whole, so stopping the worker halfway loses and repeats nothing. */
export class Storage {
  readonly #area: Area;
  readonly #vault: Vault;
  #last: Promise<unknown> = Promise.resolve();

  constructor(area: Area, vault: Vault) {
    this.#area = area;
    this.#vault = vault;
  }

  async read(): Promise<Saved> {
    const saved = await this.#area.get(null);
    for (const name of PRIVATE) {
      const value = saved[name] as Sealed | undefined;
      if (typeof value?.iv !== "string") continue;
      const text = await this.#vault.unseal(value);
      // Without its key it is gone, and what is empty takes its place.
      if (text === undefined) delete saved[name];
      else saved[name] = JSON.parse(text);
    }
    return { ...empty, ...saved };
  }

  /** Encrypts what an older version left as it was. */
  async protect(): Promise<void> {
    const saved = await this.#area.get(null);
    if (PRIVATE.some((name) => saved[name] !== undefined && typeof (saved[name] as Sealed).iv !== "string")) {
      await this.change(({ sites, watched, events, marks }) => ({ sites, watched, events, marks }));
    }
  }

  /** Never wait for the network in here: every other change waits for this one. */
  change(work: (saved: Saved) => Promise<Partial<Saved> | void> | Partial<Saved> | void): Promise<void> {
    const next = this.#last.then(async () => {
      const change = await work(await this.read());
      if (!change) return;
      const entries = Object.entries(change);
      const gone = entries.filter(([, value]) => value === undefined).map(([key]) => key);
      const kept = entries.filter(([, value]) => value !== undefined);
      for (const entry of kept) if ((PRIVATE as readonly string[]).includes(entry[0])) entry[1] = (await this.#vault.seal(JSON.stringify(entry[1]))) as never;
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
