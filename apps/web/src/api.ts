import type { Actor, Draft, TimeEntry, Timer } from "@tymora/core";

export interface Note {
  id: string;
  at: number;
  actor: Actor;
  text: string;
}

export interface Review {
  drafts: Draft[];
  entries: TimeEntry[];
  /** Timers that have not stopped, so they cannot be reviewed yet. */
  running: Timer[];
  notes: Note[];
  /** Records set aside because the device clock ran ahead. */
  rejected: number;
}

export class SignedOutError extends Error {}

export class Api {
  readonly #token: string;

  constructor(token: string) {
    this.#token = token;
  }

  review(from: number, to: number) {
    return this.#send<Review>("GET", `/v1/review?from=${from}&to=${to}`);
  }

  save({ id, ...fields }: TimeEntry, replaces: string[] = []) {
    return this.#send<TimeEntry>("PUT", `/v1/entries/${encodeURIComponent(id)}`, { ...fields, replaces });
  }

  undo(id: string) {
    return this.#send<{ removed: boolean }>("DELETE", `/v1/entries/${encodeURIComponent(id)}`);
  }

  async #send<T>(method: string, path: string, body?: object): Promise<T> {
    const response = await fetch(path, {
      method,
      headers: {
        authorization: `Bearer ${this.#token}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => {
      throw new Error("Could not reach the server. Check that it is running, then try again.");
    });
    const reply = await response.json().catch(() => undefined);
    if (response.status === 401) throw new SignedOutError("That token was not accepted. It may be mistyped or revoked.");
    if (!response.ok) throw new Error(reply?.error?.message ?? `The server answered with an error (${response.status}).`);
    return reply as T;
  }
}

/** crypto.randomUUID is missing on plain HTTP, which is how the page loads over a VPN. */
export function newId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
