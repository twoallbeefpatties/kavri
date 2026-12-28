import { createHash, randomBytes, randomInt } from "node:crypto";

export const PAIRING_MS = 10 * 60_000;
const MOST_OPEN = 10_000;
/** No vowels, so no words, and nothing that looks like something else. */
const LETTERS = "BCDFGHJKLMNPQRSTVWXZ";

const hash = (secret: string) => createHash("sha256").update(secret).digest("base64url");
/** However it was typed. */
const plain = (code: string) => code.toUpperCase().replace(/[^A-Z]/g, "");

interface Request {
  name: string;
  code: string;
  until: number;
  /** Unanswered until this is set. */
  answer?: { person: string } | "refused";
}

/**
 * Devices that ask to be connected. The device keeps a secret and shows a short code. Its person signs in to the web
 * app, sees the same code there, and allows it. Then the secret gets the device its token, once. The code alone gets
 * nobody anything, so it can be in an address. Only in memory, so a restart ends them all.
 */
export class Pairing {
  /** By the hash of the secret. */
  readonly #open = new Map<string, Request>();

  ask(name: string, now: number): { secret: string; code: string; expiresAt: number } {
    for (const [old, request] of this.#open) if (request.until <= now) this.#open.delete(old);
    if (this.#open.size >= MOST_OPEN) this.#open.delete(this.#open.keys().next().value!);
    const secret = randomBytes(32).toString("base64url");
    let letters: string;
    do letters = Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
    while (this.#byCode(letters, now));
    const until = now + PAIRING_MS;
    this.#open.set(hash(secret), { name, code: letters, until });
    return { secret, code: `${letters.slice(0, 4)}-${letters.slice(4)}`, expiresAt: until };
  }

  /** What an unanswered code is for. */
  find(code: string, now: number): { name: string } | undefined {
    const request = this.#byCode(plain(code), now);
    return request && !request.answer ? { name: request.name } : undefined;
  }

  /** @param person who allows it, or undefined to refuse it. Returns false if there is nothing left to answer. */
  answer(code: string, person: string | undefined, name: string | undefined, now: number): boolean {
    const request = this.#byCode(plain(code), now);
    if (!request || request.answer) return false;
    request.answer = person === undefined ? "refused" : { person };
    if (name) request.name = name;
    return true;
  }

  /** An answer is given once. */
  take(secret: string, now: number): "waiting" | "refused" | "gone" | { person: string; name: string } {
    const key = hash(secret);
    const request = this.#open.get(key);
    if (!request || request.until <= now) return "gone";
    if (!request.answer) return "waiting";
    this.#open.delete(key);
    return request.answer === "refused" ? "refused" : { person: request.answer.person, name: request.name };
  }

  #byCode(code: string, now: number): Request | undefined {
    for (const request of this.#open.values()) if (request.code === code && request.until > now) return request;
    return undefined;
  }
}
