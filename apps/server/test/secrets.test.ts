import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Secrets, WrongKey, type Keys } from "../src/secrets.js";
import { Store } from "../src/store.js";
import { codeAt } from "../src/two-factor.js";

const KEY = "a".repeat(64);
const OTHER = "b".repeat(64);
const CALENDAR = "https://calendar.example.com/private-1234/basic.ics";
let folder: string;
let path: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "kavri-secrets-"));
  path = join(folder, "kavri.sqlite");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const use = <T>(keys: Keys | undefined, work: (store: Store) => T): T => {
  const store = new Store(path, keys);
  try {
    return work(store);
  } finally {
    store.close();
  }
};
/** Someone with one of each secret. Returns the authenticator key. */
const fill = (store: Store) => {
  const { id } = store.createUser({ name: "Ann", email: "ann@example.com", role: "owner", passwordHash: "x" }, 1)!;
  const secret = store.startAuthenticator(id)!;
  expect(store.confirmAuthenticator(id, codeAt(secret, 100), 100 * 30_000, "")).toHaveLength(10);
  store.setGithub(id, { token: "ghp_secret", login: "ann" });
  store.setCalendar(id, { url: CALENDAR, titles: true });
  return { id, secret };
};
const works = (store: Store, { id, secret }: { id: string; secret: string }, step: number) => {
  expect(store.github(id)?.token).toBe("ghp_secret");
  expect(store.calendar(id)?.url).toBe(CALENDAR);
  expect(store.useCode(id, codeAt(secret, step), step * 30_000)).toBe(true);
};
const onDisk = () => readdirSync(folder).filter((name) => !name.endsWith(".key")).map((name) => readFileSync(join(folder, name), "latin1")).join("");

it("keeps no secret readable in the database's files", () => {
  const ann = use({ key: KEY }, fill);
  for (const secret of [ann.secret, "ghp_secret", "private-1234", KEY]) expect(onDisk()).not.toContain(secret);
  use({ key: KEY }, (store) => works(store, ann, 200));
  expect(() => use({ key: OTHER }, () => {})).toThrow(WrongKey);
  // Looking into a backup needs no key, but reading a secret does.
  expect(() => use(undefined, (store) => store.github(ann.id))).toThrow(WrongKey);
});

it("encrypts what an older version left readable, and leaves none of it behind", () => {
  const ann = use({ key: KEY }, fill);
  const db = new DatabaseSync(path);
  db.exec(`DELETE FROM settings WHERE name = 'secretLock'; UPDATE authenticators SET secret = '${ann.secret}'; UPDATE github_accounts SET token = 'ghp_secret'; UPDATE calendars SET url = '${CALENDAR}'`);
  db.close();
  expect(onDisk()).toContain("ghp_secret");
  use({ key: OTHER }, (store) => {
    for (const secret of [ann.secret, "ghp_secret", "private-1234"]) expect(onDisk()).not.toContain(secret);
    works(store, ann, 200);
  });
});

it("moves from the key it made to the person's own, but only when the server starts", () => {
  const ann = use({ make: () => KEY }, fill);
  use({ key: OTHER, made: KEY }, (store) => works(store, ann, 200));
  use({ made: KEY }, (store) => works(store, ann, 300));
  use({ key: OTHER, made: KEY, change: true }, (store) => works(store, ann, 400));
  expect(() => use({ made: KEY }, () => {})).toThrow(WrongKey);
  use({ key: OTHER }, (store) => works(store, ann, 500));
});

it("never makes a new key for secrets whose key is lost", () => {
  use({ key: KEY }, fill);
  expect(() => use({ make: () => OTHER }, () => {})).toThrow("there is no key");
});

it("ties each secret to its person and place", () => {
  const secrets = new Secrets("a phrase that someone thought of themselves");
  const sealed = secrets.seal("x", "calendars ann");
  expect(secrets.open(sealed, "calendars ann")).toBe("x");
  expect(() => secrets.open(sealed, "calendars sam")).toThrow();
  expect(() => secrets.open("x", "calendars ann")).toThrow();
});

const server = (args: string[], env: Record<string, string> = {}) =>
  new Promise<{ code: number; text: string }>((done) => {
    const main = fileURLToPath(new URL("../dist/main.js", import.meta.url));
    execFile(process.execPath, [main, ...args], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, KAVRI_DB: path, KAVRI_BACKUP_KEEP: "0", ...env } }, (error, out, err) =>
      done({ code: error ? Number(error.code) : 0, text: out + err }),
    );
  });

it("makes a key when there is none, encrypts backups with the person's own, and can start over without it", async () => {
  expect((await server(["user", "add", "ann@example.com"])).code).toBe(0);
  expect(readFileSync(`${path}.key`, "utf8")).toMatch(/^[0-9a-f]{64}\n$/);
  const file = join(folder, "saved.backup");
  // Nobody else has the key that the server made, so it must not lock a backup.
  expect((await server(["backup", file])).text).toContain("It is not encrypted");
  rmSync(file);

  rmSync(`${path}.key`);
  rmSync(path);
  const own = { KAVRI_SECRET_KEY: KEY };
  use({ key: KEY }, fill);
  expect((await server(["backup", file], own)).text).toContain("encrypted with KAVRI_SECRET_KEY");
  expect((await server(["check-backup", file], own)).text).toContain("can be restored");
  expect((await server(["check-backup", file], { KAVRI_SECRET_KEY: OTHER })).text).toContain("is not that backup's password");
  expect((await server(["forget-secrets"], own)).text).toContain("Nothing was changed");

  const lost = await server(["user", "list"]);
  expect([lost.code, lost.text]).toEqual([1, expect.stringContaining("forget-secrets")]);
  expect(existsSync(`${path}.key`)).toBe(false);
  expect((await server(["forget-secrets"])).code).toBe(0);
  expect((await server(["user", "list"])).text).toContain("ann@example.com");
  use({ made: readFileSync(`${path}.key`, "utf8").trim() }, (store) => {
    const ann = store.users()[0]!;
    expect([ann.twoFactor, store.github(ann.id), store.calendar(ann.id)]).toEqual([false, undefined, undefined]);
    expect(store.audit.list({}, 10).map(({ action }) => action)).toEqual(expect.arrayContaining(["secrets_forgotten", "two_factor_off"]));
  });
  expect((await server([], { KAVRI_SECRET_KEY: "short" })).text).toContain("at least 32");
}, 30_000);
