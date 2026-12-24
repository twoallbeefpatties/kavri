import { randomBytes } from "node:crypto";

export const PAIRING_MS = 5 * 60_000;
const MOST_OPEN = 10_000;

/**
 * Codes that add a device. The link that opens VS Code holds one in place of a token, since links end up in histories
 * and logs. Each works once and soon ends. They are only in memory, so a restart ends them too.
 */
export class Pairing {
  readonly #open = new Map<string, { person: string; name: string; until: number }>();

  /** A new code takes the place of the person's last one. */
  start(person: string, name: string, now: number): { code: string; expiresAt: number } {
    for (const [old, waiting] of this.#open) if (waiting.until <= now || waiting.person === person) this.#open.delete(old);
    if (this.#open.size >= MOST_OPEN) this.#open.delete(this.#open.keys().next().value!);
    const code = randomBytes(32).toString("base64url");
    const until = now + PAIRING_MS;
    this.#open.set(code, { person, name, until });
    return { code, expiresAt: until };
  }

  use(code: string, now: number): { person: string; name: string } | undefined {
    const waiting = this.#open.get(code);
    this.#open.delete(code);
    return waiting && waiting.until > now ? waiting : undefined;
  }
}
