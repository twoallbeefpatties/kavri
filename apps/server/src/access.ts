import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

export type Role = "owner" | "admin" | "user";
export const ROLES: readonly Role[] = ["owner", "admin", "user"];

/** Checks ask for a permission, never a role, so what a role may do can change in one place. */
export type Permission = "people.manage" | "projects.manage" | "time.review" | "server.manage";
const GRANTS: Record<Role, readonly Permission[]> = {
  owner: ["people.manage", "projects.manage", "time.review", "server.manage"],
  admin: ["people.manage", "projects.manage", "time.review"],
  user: [],
};

export const permissionsOf = (role: Role | null): readonly Permission[] => (role ? GRANTS[role] : []);

/**
 * Whether someone may change an account with this role, or give it. Whoever runs the server may change any.
 * Others only change accounts that can do nothing special, or an admin could reset an owner's password and take over.
 */
export const mayManage = (role: Role | null, other: Role): boolean => {
  const own = permissionsOf(role);
  return own.includes("people.manage") && (own.includes("server.manage") || permissionsOf(other).length === 0);
};

/** Emails are compared in this form, so capitals and stray spaces do not matter. */
export const cleanEmail = (email: string) => email.trim().toLowerCase();
export const isEmail = (email: string) => email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(email);

const KEY_BYTES = 32;
const COST = { N: 65_536, r: 8, p: 2 };
/** Each check takes about 64 MB, so only a few run at once. */
const MAX_WAITING = 20;
let queue: Promise<unknown> = Promise.resolve();
let waiting = 0;

export class BusyError extends Error {}

function derive(password: string, salt: Buffer, cost: typeof COST): Promise<Buffer> {
  if (waiting >= MAX_WAITING) return Promise.reject(new BusyError());
  waiting++;
  const options: ScryptOptions = { ...cost, maxmem: 256 * cost.N * cost.r };
  const work = queue.then(
    () =>
      new Promise<Buffer>((resolve, reject) => {
        // The same password can be typed as different characters on different systems.
        scrypt(password.normalize("NFKC"), salt, KEY_BYTES, options, (error, key) =>
          error ? reject(error) : resolve(key),
        );
      }),
  );
  queue = work.catch(() => undefined).finally(() => waiting--);
  return work;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, COST);
  return ["scrypt", COST.N, COST.r, COST.p, salt.toString("base64"), key.toString("base64")].join("$");
}

/** Without a saved hash it does the same work, so timing does not tell which emails have accounts. */
export async function checkPassword(password: string, saved: string | null): Promise<boolean> {
  const [, N, r, p, salt = "", key = ""] = saved?.split("$") ?? [];
  if (!saved) {
    await derive(password, randomBytes(16), COST);
    return false;
  }
  const expected = Buffer.from(key, "base64");
  const actual = await derive(password, Buffer.from(salt, "base64"), { N: Number(N), r: Number(r), p: Number(p) });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Slows down password guessing. Kept in memory, so a restart clears it. */
export class Throttle {
  readonly #tries = new Map<string, { count: number; until: number }>();

  constructor(
    readonly limit = 10,
    readonly windowMs = 15 * 60_000,
    readonly most = 10_000,
  ) {}

  /** Counts the try before the password is checked, so many at once cannot slip past. */
  allow(key: string, now: number): boolean {
    for (const [old, { until }] of this.#tries) if (until <= now) this.#tries.delete(old);
    const tries = this.#tries.get(key) ?? { count: 0, until: now + this.windowMs };
    if (tries.count >= this.limit) return false;
    // Made-up emails must not fill the memory, nor keep anyone else out once it is full.
    if (this.#tries.size >= this.most && !this.#tries.has(key)) this.#forgetOne();
    tries.count++;
    this.#tries.set(key, tries);
    return true;
  }

  /** Whether the last try was used, so nothing more is checked until the window ends. */
  isFull(key: string): boolean {
    return (this.#tries.get(key)?.count ?? 0) >= this.limit;
  }

  /** Takes a try back that was never checked. */
  giveBack(key: string) {
    const tries = this.#tries.get(key);
    if (tries && tries.count > 0) tries.count--;
  }

  clear(key: string) {
    this.#tries.delete(key);
  }

  /** The one with the fewest tries, and the oldest of those, so a flood of names tried once does not reset one being guessed at. */
  #forgetOne() {
    let least: [string, number] | undefined;
    for (const [key, { count }] of this.#tries) if (!least || count < least[1]) least = [key, count];
    if (least) this.#tries.delete(least[0]);
  }
}
