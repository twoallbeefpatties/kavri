import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TimeEntry } from "@kavri/core";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { checkPassword, hashPassword, Throttle } from "../src/access.js";
import { buildApp } from "../src/app.js";
import { migrations, Store } from "../src/store.js";

const MIN = 60_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5, 15);
const PASSWORD = "correct horse battery";
const HOST = { host: "127.0.0.1:4170" };

let store: Store;
let app: FastifyInstance;
let now: number;

beforeEach(async () => {
  now = T0 + 300 * MIN;
  store = new Store(":memory:");
  app = await buildApp({ store, now: () => now });
});
afterEach(async () => {
  await app.close();
  store.close();
});

type Reply = Awaited<ReturnType<FastifyInstance["inject"]>>;
type Method = "GET" | "POST" | "PUT" | "DELETE";
const call = (method: Method, url: string, headers: Record<string, string> = {}, payload?: object): Promise<Reply> =>
  app.inject({ method, url: `/v1${url}`, headers: { ...HOST, ...headers }, ...(payload && { payload }) });
const cookieOf = (reply: Reply) => ({ cookie: String(reply.headers["set-cookie"]).split(";")[0]! });
const code = (reply: Reply) => [reply.statusCode, reply.json().error?.code];

const setUp = async () =>
  cookieOf(await call("POST", "/auth/setup", {}, { name: "Zach", email: "Zach@Example.com ", password: PASSWORD }));
const signIn = (email: string, password = PASSWORD) => call("POST", "/auth/sign-in", {}, { email, password });
const invite = async (owner: Record<string, string>, email = "sam@example.com", role = "user") => {
  const { person, link } = (await call("POST", "/people", owner, { name: "Sam", email, role })).json();
  const joined = await call("POST", "/auth/join", {}, { token: link, password: PASSWORD });
  return { id: person.id as string, link: link as string, session: cookieOf(joined) };
};
const event = (id: string, minute: number) => ({
  id,
  at: T0 + minute * MIN,
  timeZone: "UTC",
  actor: { type: "person" },
  context: { key: "github.com/owner/repo" },
});
const entry = (from: number, to: number) => ({
  status: "accepted",
  actor: { type: "person" },
  context: { key: "app" },
  start: T0 + from * MIN,
  end: T0 + to * MIN,
  timeZone: "UTC",
  corrected: false,
});
const RANGE = `from=${T0 - DAY}&to=${T0 + DAY}`;
const reviewed = async (headers: Record<string, string>) => (await call("GET", `/review?${RANGE}`, headers)).json();
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

describe("the first account", () => {
  it("takes over earlier devices and time, and their tokens keep working", async () => {
    const { token } = store.createDevice("laptop");
    await call("POST", "/events", bearer(token), { events: [event("a", 0), event("b", 5)] });
    store.putEntry(null, { ...entry(60, 90), id: "one" } as TimeEntry, [], now);
    expect((await call("GET", "/auth")).json()).toEqual({ needsSetup: true, canSetUp: true });

    const zach = await setUp();
    expect((await call("GET", "/auth", zach)).json()).toMatchObject({
      needsSetup: false,
      me: { name: "Zach", email: "zach@example.com", role: "owner", permissions: ["people.manage", "projects.manage", "time.review", "server.manage"] },
    });
    for (const headers of [zach, bearer(token)]) {
      const { drafts, entries } = await reviewed(headers);
      expect([drafts.length, entries.length]).toEqual([1, 1]);
    }
    await call("POST", "/events", bearer(token), { events: [event("c", 200), event("d", 205)] });
    expect((await reviewed(zach)).drafts).toHaveLength(2);
    expect((await call("GET", "/devices", zach)).json().devices).toMatchObject([{ name: "laptop", lastSeenAt: now }]);
  });

  it("can be made once, and only from the server's own computer", async () => {
    const account = { name: "Eve", email: "eve@example.com", password: PASSWORD };
    expect(code(await call("POST", "/auth/setup", { host: "kavri.example.com" }, account))).toEqual([403, "not_local"]);
    expect(code(await call("POST", "/auth/setup", { "x-forwarded-for": "1.2.3.4" }, account))).toEqual([403, "not_local"]);
    expect((await call("GET", "/auth", { host: "evil.test:4170" })).json().canSetUp).toBe(false);
    const both = await Promise.all([1, 2].map(() => call("POST", "/auth/setup", {}, account)));
    expect(both.map((reply) => reply.statusCode).sort()).toEqual([200, 409]);
    expect(store.users()).toHaveLength(1);
  });

  it("refuses short passwords, bad emails, and unknown fields", async () => {
    const good = { name: "Z", email: "z@example.com", password: PASSWORD };
    for (const change of [{ password: "short" }, { email: "nope" }, { name: "  " }, { role: "owner" }]) {
      expect((await call("POST", "/auth/setup", {}, { ...good, ...change })).statusCode).toBe(400);
    }
    expect(store.hasUsers()).toBe(false);
  });
});

describe("signing in", () => {
  it("still knows a browser that signed in when Kavri was called Tymora", async () => {
    const { cookie } = await setUp();
    const old = { cookie: cookie.replace("kavri_session", "tymora_session") };
    expect(old.cookie).not.toBe(cookie);
    expect((await call("GET", "/auth", old)).json().me.name).toBe("Zach");
    expect((await call("GET", "/devices", old)).statusCode).toBe(200);
  });

  it("works with the right password, and says the same thing for every wrong one", async () => {
    await setUp();
    expect((await signIn("ZACH@example.com")).json().name).toBe("Zach");
    const wrong = await signIn("zach@example.com", "wrong");
    const unknown = await signIn("nobody@example.com", "wrong");
    expect(code(wrong)).toEqual([401, "wrong_password"]);
    expect(wrong.body).toBe(unknown.body);
  });

  it("uses a cookie that scripts and other sites cannot use", async () => {
    const reply = await call("POST", "/auth/setup", {}, { name: "Z", email: "z@example.com", password: PASSWORD });
    const plain = String(reply.headers["set-cookie"]);
    expect(plain).toMatch(/HttpOnly; SameSite=Strict/);
    expect(plain).not.toContain("Secure");
    const secure = await call("POST", "/auth/sign-in", { "x-forwarded-proto": "https" }, { email: "z@example.com", password: PASSWORD });
    expect(String(secure.headers["set-cookie"])).toContain("; Secure");
    // Several proxies each add what they saw.
    for (const [proto, isSecure] of [["https,http", true], ["http, https", true], ["http", false]] as const) {
      const reply = await call("POST", "/auth/sign-in", { "x-forwarded-proto": proto }, { email: "z@example.com", password: PASSWORD });
      expect([proto, String(reply.headers["set-cookie"]).includes("; Secure")]).toEqual([proto, isSecure]);
    }
    expect(reply.headers["cache-control"]).toBe("no-store");
  });

  it("refuses changes sent by another page", async () => {
    const zach = await setUp();
    const change = (headers: Record<string, string>) => call("PUT", "/entries/x", { ...zach, ...headers }, entry(0, 5));
    expect(code(await change({ origin: "http://127.0.0.1:3000" }))).toEqual([403, "other_site"]);
    expect(code(await change({ origin: "null" }))).toEqual([403, "other_site"]);
    expect(code(await change({ "sec-fetch-site": "same-site", origin: "http://127.0.0.1:4170" }))).toEqual([403, "other_site"]);
    expect((await change({ origin: "http://127.0.0.1:4170" })).statusCode).toBe(200);
    const login = { email: "zach@example.com", password: PASSWORD };
    expect(code(await call("POST", "/auth/sign-in", { "sec-fetch-site": "cross-site" }, login))).toEqual([403, "other_site"]);
  });

  it("ends on sign-out, and after 30 days without use", async () => {
    const first = await setUp();
    const second = cookieOf(await signIn("zach@example.com"));
    expect((await call("POST", "/auth/sign-out", first)).statusCode).toBe(200);
    expect(code(await call("GET", "/timer", first))).toEqual([401, "unauthorized"]);
    now += 20 * DAY;
    expect((await call("GET", "/timer", second)).headers["set-cookie"]).toContain("Max-Age=2592000");
    now += 20 * DAY;
    expect((await call("GET", "/timer", second)).statusCode).toBe(200);
    now += 31 * DAY;
    expect((await call("GET", "/timer", second)).statusCode).toBe(401);
  });

  it("stops guessing, for that account only", async () => {
    await invite(await setUp());
    const tries = await Promise.all(Array.from({ length: 11 }, () => signIn("zach@example.com", "wrong")));
    expect(tries.filter((reply) => reply.statusCode === 429)).toHaveLength(1);
    expect((await signIn("zach@example.com")).statusCode).toBe(429);
    expect((await signIn("sam@example.com")).statusCode).toBe(200);
    now += 16 * MIN;
    expect((await signIn("zach@example.com")).statusCode).toBe(200);
  }, 20_000);

  it("changes the password and signs out everywhere else", async () => {
    const here = await setUp();
    const other = cookieOf(await signIn("zach@example.com"));
    const next = "a different password";
    expect(code(await call("POST", "/me/password", here, { current: "wrong", password: next }))).toEqual([400, "wrong_password"]);
    expect((await call("POST", "/me/password", here, { current: PASSWORD, password: next })).statusCode).toBe(200);
    expect((await call("GET", "/timer", here)).statusCode).toBe(200);
    expect((await call("GET", "/timer", other)).statusCode).toBe(401);
    expect((await signIn("zach@example.com")).statusCode).toBe(401);
    expect((await signIn("zach@example.com", next)).statusCode).toBe(200);
  });
});

describe("two people", () => {
  it("never see or change each other's time, not even an owner", async () => {
    const zach = await setUp();
    const sam = await invite(zach);
    const samsDevice = (await call("POST", "/devices", sam.session, { name: "desktop" })).json();
    const samsToken = bearer(samsDevice.token);
    await call("POST", "/events", samsToken, { events: [event("a", 0), event("b", 5)] });
    const marks = [
      { id: "s", kind: "start", at: T0 + 10 * MIN, timeZone: "UTC", actor: { type: "person" }, context: { key: "secret" } },
      { id: "n", kind: "note", at: T0 + 11 * MIN, timeZone: "UTC", actor: { type: "person" }, text: "secret" },
    ];
    expect((await call("POST", "/marks", sam.session, { marks })).json().added).toBe(2);
    expect((await call("PUT", "/entries/sams", sam.session, entry(60, 90))).statusCode).toBe(200);

    expect(await reviewed(zach)).toEqual({ drafts: [], entries: [], notes: [], commits: [], running: [], rejected: 0, setAside: [], idleMinutes: 15, awayMinutes: 5, away: [], returns: [], stops: [] });
    expect((await call("GET", "/timer", zach)).json()).toEqual({});
    expect((await call("GET", `/sessions?${RANGE}`, zach)).json().sessions).toEqual([]);
    expect((await call("GET", "/devices", zach)).json().devices).toEqual([]);

    // Taking, replacing, or removing it by ID changes nothing.
    expect((await call("PUT", "/entries/sams", zach, entry(300, 310))).statusCode).toBe(409);
    expect((await call("PUT", "/entries/mine", zach, { ...entry(60, 90), replaces: ["sams"] })).statusCode).toBe(200);
    expect((await call("DELETE", "/entries/sams", zach)).json()).toEqual({ removed: false });
    const { id } = samsDevice.device;
    expect((await call("PUT", `/devices/${id}`, zach, { name: "mine" })).statusCode).toBe(404);
    expect((await call("DELETE", `/devices/${id}`, zach)).statusCode).toBe(404);

    for (const headers of [sam.session, samsToken]) {
      const mine = await reviewed(headers);
      expect(mine.entries).toMatchObject([{ id: "sams", start: T0 + 60 * MIN }]);
      expect(mine.running).toMatchObject([{ context: { key: "secret" } }]);
      expect(mine.notes).toHaveLength(1);
      expect(mine.drafts.length).toBeGreaterThan(0);
    }
  });

  it("only an owner manages people, and never through a device", async () => {
    const zach = await setUp();
    const sam = await invite(zach);
    expect(code(await call("GET", "/people", sam.session))).toEqual([403, "not_allowed"]);
    expect(code(await call("PUT", `/people/${sam.id}`, sam.session, { role: "owner" }))).toEqual([403, "not_allowed"]);
    const { token } = (await call("POST", "/devices", zach, { name: "laptop" })).json();
    for (const path of ["/people", "/devices"]) {
      expect(code(await call("GET", path, bearer(token)))).toEqual([403, "sign_in_needed"]);
      expect((await call("GET", path)).statusCode).toBe(401);
    }
    const people = (await call("GET", "/people", zach)).body;
    expect(JSON.parse(people).people).toMatchObject([{ name: "Sam", status: "active" }, { name: "Zach" }]);
    expect(people).not.toContain("scrypt");
  });

  it("stops everything when an account is turned off, and keeps its time", async () => {
    const zach = await setUp();
    const sam = await invite(zach);
    const { token } = (await call("POST", "/devices", sam.session, { name: "desktop" })).json();
    await call("PUT", "/entries/sams", sam.session, entry(0, 30));
    expect((await call("PUT", `/people/${sam.id}`, zach, { disabled: true })).json().status).toBe("disabled");
    expect((await call("GET", "/timer", sam.session)).statusCode).toBe(401);
    expect((await call("GET", "/timer", bearer(token))).statusCode).toBe(401);
    expect(code(await signIn("sam@example.com"))).toEqual([403, "account_off"]);
    await call("PUT", `/people/${sam.id}`, zach, { disabled: false });
    expect((await reviewed(bearer(token))).entries).toHaveLength(1);
  });

  it("always leaves an owner", async () => {
    const zach = await setUp();
    const me = (await call("GET", "/auth", zach)).json().me;
    expect(code(await call("PUT", `/people/${me.id}`, zach, { disabled: true }))).toEqual([409, "yourself"]);
    expect(store.changeUser(me.id, { role: "user" }, now)).toBe("last_owner");
    expect(store.user(me.id)?.role).toBe("owner");
    expect(code(await call("POST", "/people", zach, { name: "Z", email: "ZACH@example.com", role: "user" }))).toEqual([409, "email_taken"]);
  });
});

describe("password links", () => {
  it("work once, expire, and are replaced by a new one", async () => {
    const zach = await setUp();
    const sam = await invite(zach);
    const join = (token: string) => call("POST", "/auth/join", {}, { token, password: "another password" });
    expect(code(await join(sam.link))).toEqual([404, "bad_link"]);
    const link = async () => (await call("POST", `/people/${sam.id}/link`, zach)).json().link as string;
    const old = await link();
    const current = await link();
    expect((await join(old)).statusCode).toBe(404);
    expect((await call("POST", "/auth/link", {}, { token: current })).json()).toEqual({ name: "Sam", email: "sam@example.com", twoFactor: false });
    now += DAY + 1;
    expect((await join(current)).statusCode).toBe(404);
    const fresh = await link();
    expect((await join(fresh)).json().name).toBe("Sam");
    expect((await call("GET", "/timer", sam.session)).statusCode).toBe(401);
  });

  it("let an owner made on the command line take over earlier time", async () => {
    const { token } = store.createDevice("laptop");
    const user = store.createUser({ email: "zach@example.com", name: "zach", role: "user" }, now)!;
    expect(user).toMatchObject({ role: "owner", status: "invited" });
    expect((await signIn("zach@example.com")).statusCode).toBe(401);
    const joined = await call("POST", "/auth/join", {}, { token: store.createPasswordLink(user.id, now), password: PASSWORD });
    expect((await call("GET", "/devices", cookieOf(joined))).json().devices).toHaveLength(1);
    expect((await call("GET", "/timer", bearer(token))).statusCode).toBe(200);
  });
});

it("a removed device cannot connect, and its time stays", async () => {
  const zach = await setUp();
  const { device, token } = (await call("POST", "/devices", zach, { name: " laptop " })).json();
  expect(device.name).toBe("laptop");
  await call("POST", "/events", bearer(token), { events: [event("a", 0), event("b", 5)] });
  expect((await call("DELETE", `/devices/${device.id}`, zach)).statusCode).toBe(200);
  expect((await call("GET", "/timer", bearer(token))).statusCode).toBe(401);
  expect((await call("GET", "/devices", zach)).json().devices).toEqual([]);
  expect((await reviewed(zach)).drafts).toHaveLength(1);
});

it("upgrades a database from before accounts, keeps a copy, and stores no secrets", async () => {
  const folder = mkdtempSync(join(tmpdir(), "kavri-"));
  const path = join(folder, "old.sqlite");
  try {
    const old = new DatabaseSync(path);
    for (const step of migrations.slice(0, 4)) old.exec(step);
    old.exec(`PRAGMA user_version = 4;
      INSERT INTO devices VALUES ('d', 'laptop', 'x', 1, NULL);
      INSERT INTO events VALUES ('d', 'e', 10, 11, 'UTC', NULL, 'app', NULL);
      INSERT INTO marks VALUES ('d', 'm', 'note', 12, 12, 'UTC', NULL, NULL, NULL, 'hi');
      INSERT INTO entries VALUES ('t', 'accepted', 10, 20, 'UTC', NULL, 'app', NULL, 0, 1, 1);`);
    old.close();
    const upgraded = new Store(path);
    const user = upgraded.createUser({ email: "z@x", name: "Z", role: "user", passwordHash: await hashPassword(PASSWORD) }, 1)!;
    expect(upgraded.eventsBetween(user.id, 0, 100)).toHaveLength(1);
    expect(upgraded.notesBetween(user.id, 0, 100)).toHaveLength(1);
    expect(upgraded.entriesBetween(user.id, 0, 100)).toHaveLength(1);
    expect(upgraded.entriesBetween(null, 0, 100)).toEqual([]);
    const secrets = [PASSWORD, upgraded.signIn(user.id, 1), upgraded.createPasswordLink(user.id, 1)];
    upgraded.close();
    const saved = readFileSync(path);
    for (const secret of secrets) expect(saved.includes(secret)).toBe(false);
    const copy = `${path}.before-v${migrations.length}`;
    expect(existsSync(copy)).toBe(true);
    const before = new DatabaseSync(copy);
    expect(before.prepare("SELECT count(*) AS n FROM entries").get()?.n).toBe(1);
    before.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it("checks passwords", async () => {
  const saved = await hashPassword(PASSWORD);
  expect(saved).not.toBe(await hashPassword(PASSWORD));
  expect(await checkPassword(PASSWORD, saved)).toBe(true);
  expect(await checkPassword(`${PASSWORD} `, saved)).toBe(false);
  expect(await checkPassword(PASSWORD, null)).toBe(false);
});

it("forgets old tries", () => {
  const throttle = new Throttle(2, 100);
  expect([throttle.allow("a", 0), throttle.allow("a", 1), throttle.allow("a", 2), throttle.allow("b", 2)]).toEqual([true, true, false, true]);
  expect(throttle.allow("a", 101)).toBe(true);
});

describe("managing people", () => {
  const three = async () => {
    const zach = await setUp();
    const ada = await invite(zach, "ada@example.com", "admin");
    const sam = await invite(zach);
    const zachId = (await call("GET", "/auth", zach)).json().me.id as string;
    return { zach, zachId, ada, sam };
  };

  it("lets an admin manage users, projects, and reviews, but not the server", async () => {
    const { ada, sam } = await three();
    const me = (await call("GET", "/auth", ada.session)).json().me;
    expect(me).toMatchObject({ role: "admin", permissions: ["people.manage", "projects.manage", "time.review"] });
    expect((await call("PUT", `/people/${sam.id}`, ada.session, { name: " Sam B ", email: "SAM.B@example.com" })).json()).toMatchObject({ name: "Sam B", email: "sam.b@example.com", mayChange: true });
    expect((await signIn("sam.b@example.com")).statusCode).toBe(200);
    expect((await signIn("sam@example.com")).statusCode).toBe(401);
    expect((await call("POST", "/projects", ada.session, { name: "Booking" })).statusCode).toBe(200);
    expect(code(await call("PUT", "/settings", ada.session, { currency: "EUR" }))).toEqual([403, "not_allowed"]);
    expect(code(await call("GET", "/backups", ada.session))).toEqual([403, "not_allowed"]);
  });

  it("never lets an admin change an owner or another admin, or make one", async () => {
    const { zach, zachId, ada, sam } = await three();
    const eve = await invite(zach, "eve@example.com", "admin");
    for (const id of [zachId, eve.id]) {
      const tries: [Method, string, object?][] = [
        ["PUT", "", { name: "x" }], ["PUT", "", { email: "x@example.com" }], ["PUT", "", { role: "user" }], ["PUT", "", { disabled: true }],
        ["DELETE", ""], ["POST", "/link"], ["POST", "/sign-out"], ["DELETE", "/two-factor"], ["PUT", "/projects", { projectIds: [] }], ["DELETE", "/devices/any"],
      ];
      for (const [method, path, payload] of tries) {
        expect([path, ...code(await call(method, `/people/${id}${path}`, ada.session, payload))]).toEqual([path, 403, "not_allowed"]);
      }
    }
    for (const role of ["owner", "admin"]) {
      expect(code(await call("PUT", `/people/${sam.id}`, ada.session, { role }))).toEqual([403, "not_allowed"]);
      expect(code(await call("POST", "/people", ada.session, { name: "N", email: "n@example.com", role }))).toEqual([403, "not_allowed"]);
    }
    expect(code(await call("PUT", `/people/${ada.id}`, ada.session, { role: "owner" }))).toEqual([409, "yourself"]);
    const { people } = (await call("GET", "/people", ada.session)).json();
    expect(people.filter((person: { mayChange: boolean }) => person.mayChange).map(({ id }: { id: string }) => id)).toEqual([sam.id]);
    // What an admin may do ends with the role, also where they are signed in already.
    await call("PUT", `/people/${ada.id}`, zach, { role: "user" });
    expect(code(await call("GET", "/people", ada.session))).toEqual([403, "not_allowed"]);
  });

  it("keeps an admin out of other people's time", async () => {
    const { ada, sam } = await three();
    await call("PUT", "/entries/sams", sam.session, entry(0, 30));
    expect((await reviewed(ada.session)).entries).toEqual([]);
    expect((await call("GET", `/time?${RANGE}`, ada.session)).json().entries).toEqual([]);
  });

  it("removes a lost device and signs out browsers, each without the other", async () => {
    const { ada, sam } = await three();
    const { device, token } = (await call("POST", "/devices", sam.session, { name: "laptop" })).json();
    await call("GET", "/timer", bearer(token));
    const seen = (await call("GET", `/people/${sam.id}`, ada.session)).json();
    // When it connected would tell when its person works.
    expect(seen.devices).toEqual([{ id: device.id, name: "laptop", createdAt: device.createdAt }]);
    expect(code(await call("DELETE", `/people/${sam.id}/devices/other`, ada.session))).toEqual([404, "no_device"]);
    await call("POST", `/people/${sam.id}/sign-out`, ada.session);
    expect((await call("GET", "/timer", sam.session)).statusCode).toBe(401);
    expect((await call("GET", "/timer", bearer(token))).statusCode).toBe(200);
    await call("DELETE", `/people/${sam.id}/devices/${device.id}`, ada.session);
    expect((await call("GET", "/timer", bearer(token))).statusCode).toBe(401);
  });

  it("chooses the projects someone is on", async () => {
    const { ada, sam } = await three();
    const project = async (name: string, membersOnly: boolean) => (await call("POST", "/projects", ada.session, { name, membersOnly })).json().id as string;
    const [secret, other, open] = [await project("Secret", true), await project("Other", true), await project("Open", false)];
    const names = async () => (await call("GET", "/catalog", sam.session)).json().projects.map(({ name }: { name: string }) => name).sort();
    const put = (projectIds: string[]) => call("PUT", `/people/${sam.id}/projects`, ada.session, { projectIds });
    expect(await names()).toEqual(["Open"]);
    await put([secret, other]);
    expect(await names()).toEqual(["Open", "Other", "Secret"]);
    expect(code(await put([open]))).toEqual([409, "open_project"]);
    expect(await names()).toEqual(["Open", "Other", "Secret"]);
    await put([other]);
    expect(await names()).toEqual(["Open", "Other"]);
  });

  it("lets an admin delete only someone who never joined", async () => {
    const { ada, sam } = await three();
    expect(code(await call("DELETE", `/people/${sam.id}`, ada.session))).toEqual([403, "not_allowed"]);
    const add = async () => (await call("POST", "/people", ada.session, { name: "Typo", email: "typo@example.com", role: "user" })).json();
    const { person, link } = await add();
    expect((await call("DELETE", `/people/${person.id}`, ada.session)).statusCode).toBe(200);
    expect(code(await call("POST", "/auth/join", {}, { token: link, password: PASSWORD }))).toEqual([404, "bad_link"]);
    // Recorded time is never lost this way, even for someone who has not joined.
    const again = (await add()).person;
    const { token } = store.createDevice("laptop", again.id);
    await call("POST", "/events", bearer(token), { events: [event("a", 0)] });
    expect(code(await call("DELETE", `/people/${again.id}`, ada.session))).toEqual([409, "in_use"]);
    expect((await call("GET", "/timer", bearer(token))).statusCode).toBe(200);
  });

  it("deletes someone and everything of theirs, once their account is off, and nobody else's", async () => {
    // In a file, so that every table can be read afterwards.
    const folder = mkdtempSync(join(tmpdir(), "kavri-delete-"));
    // Runs after the store is closed. Windows deletes no file that is still open.
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    await app.close();
    store.close();
    store = new Store(join(folder, "kavri.sqlite"), { key: "a".repeat(64) });
    app = await buildApp({ store, now: () => now });
    const { zach, zachId, ada, sam } = await three();
    const project = (await call("POST", "/projects", zach, { name: "Site", repos: ["github.com/owner/repo"], needsReview: true })).json().id;
    for (const [who, id] of [[sam.session, sam.id], [ada.session, ada.id]] as const) {
      const { token } = store.createDevice("laptop", id);
      await call("POST", "/events", bearer(token), { events: [event("a", 0), event("b", 5)] });
      store.addMarks(store.devicesOf(id)[0]!.id, [{ id: "n", kind: "note", at: T0, timeZone: "UTC", actor: { type: "person" }, text: "hello" }], now);
      store.putEntry(id, { ...entry(60, 90), id: `entry-${id}`, projectId: project } as TimeEntry, [], now);
      store.setCalendar(id, { url: "https://example.com/a.ics", titles: false });
      store.setGithub(id, { token: "t", login: "l" });
      store.work.setPlan({ personId: id, projectId: project, week: "2026-01-05", hours: 5 });
      store.work.submitWeek(id, { week: "2026-01-05", start: T0 - DAY, end: T0 + DAY }, now);
      expect((await reviewed(who)).entries).toHaveLength(1);
    }
    const { reviews } = (await call("GET", "/reviews?from=2026-01-05&to=2026-01-05", zach)).json();
    expect(reviews).toHaveLength(2);
    store.work.addTask(ada.id, { name: "Fix it", projectId: project, personId: sam.id, column: "todo" }, now);
    const before = await reviewed(ada.session);

    const device = store.devicesOf(sam.id)[0]!.id;
    const remove = (who: Record<string, string>) => call("DELETE", `/people/${sam.id}`, who);
    expect(code(await remove(zach))).toEqual([409, "in_use"]);
    await call("PUT", `/people/${sam.id}`, zach, { disabled: true });
    // An admin can turn someone off, but not take their time.
    expect(code(await remove(ada.session))).toEqual([403, "not_allowed"]);
    expect((await remove(zach)).statusCode).toBe(200);
    expect(code(await remove(zach))).toEqual([404, "no_person"]);

    // Nothing in any table still names them, apart from the list of what was done to accounts.
    const db = new DatabaseSync(join(folder, "kavri.sqlite"), { readOnly: true });
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name <> 'audit_log'").all();
    const holding = tables.filter(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()).includes(sam.id) || JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()).includes(device));
    db.close();
    expect(holding).toEqual([]);
    expect(store.eventsBetween(sam.id, 0, now)).toEqual([]);
    expect(store.entriesBetween(sam.id, 0, now)).toEqual([]);
    expect(await reviewed(ada.session)).toEqual(before);
    const left = (await call("GET", "/reviews?from=2026-01-05&to=2026-01-05", zach)).json().reviews;
    expect(left.map(({ personId }: { personId: string }) => personId)).toEqual([ada.id]);
    expect(store.work.catalog(zachId).tasks.map(({ personId }) => personId)).toEqual([null]);
    expect((await call("GET", "/people/changes", zach)).json().changes[0]).toMatchObject({ action: "deleted", detail: "time", personName: "Sam" });
    // The email is free again.
    expect((await call("POST", "/people", zach, { name: "Sam", email: "sam@example.com", role: "user" })).statusCode).toBeLessThan(300);
  });

  it("notes who changed what, without emails or links", async () => {
    const { ada, sam } = await three();
    await call("PUT", `/people/${sam.id}`, ada.session, { name: "Sam B", email: "new@example.com" });
    await call("PUT", `/people/${sam.id}`, ada.session, { name: "Sam B" });
    const { link } = (await call("POST", `/people/${sam.id}/link`, ada.session)).json();
    const reply = await call("GET", "/people/changes", ada.session);
    expect(reply.json().changes.map(({ action, detail }: { action: string; detail: string }) => [action, detail])).toEqual([
      ["link", ""], ["email", ""], ["name", "Sam"], ["added", "user"], ["added", "admin"], ["added", "owner"],
    ]);
    expect(reply.body).not.toContain("@");
    expect(reply.body).not.toContain(link);
    expect((await call("GET", `/people/${sam.id}`, ada.session)).json().changes).toHaveLength(4);
    expect(code(await call("GET", "/people/changes", sam.session))).toEqual([403, "not_allowed"]);
    expect(code(await call("GET", `/people/${ada.id}`, sam.session))).toEqual([403, "not_allowed"]);
  });
});

it("ends a password link when its person gets another role, so whoever made it cannot use it", async () => {
  const zach = await setUp();
  const { person, link } = (await call("POST", "/people", zach, { name: "Bob", email: "bob@example.com", role: "user" })).json();
  expect((await call("PUT", `/people/${person.id}`, zach, { role: "admin" })).statusCode).toBe(200);
  expect((await call("POST", "/auth/join", {}, { token: link, password: PASSWORD })).statusCode).toBeGreaterThanOrEqual(400);
});

it("does not count a try that a busy server never checked, and notes an account that is off only so often", async () => {
  const zach = await setUp();
  await Promise.all(Array.from({ length: 40 }, (_, i) => (i < 25 ? signIn(`nobody${i}@example.com`) : signIn("zach@example.com"))));
  expect((await signIn("zach@example.com")).statusCode).toBe(200);
  const sam = await invite(zach);
  await call("PUT", `/people/${sam.id}`, zach, { disabled: true });
  for (let i = 0; i < 13; i++) await signIn("sam@example.com");
  expect(store.audit.list({}, 100).filter(({ detail }) => detail.startsWith("account is turned off"))).toHaveLength(10);
}, 60_000);

it("lets people in when made-up emails fill the memory for wrong passwords", () => {
  const throttle = new Throttle(3, 100, 5);
  for (let i = 0; i < 3; i++) throttle.allow("guessed", 0);
  for (let i = 0; i < 50; i++) expect(throttle.allow(`made-up-${i}`, 0)).toBe(true);
  expect(throttle.allow("someone", 0)).toBe(true);
  // The flood does not give the one being guessed at more tries.
  expect(throttle.allow("guessed", 0)).toBe(false);
});

describe("connecting a device by signing in", () => {
  const ask = async (name = " laptop ") => (await call("POST", "/auth/requests", {}, { name })).json() as { secret: string; code: string; expiresAt: number };
  const take = (secret: string) => call("POST", "/auth/requests/token", {}, { secret });
  const answer = (who: Record<string, string>, value: string, body: object) => call("POST", `/devices/requests/${value}`, who, body);

  it("adds the device for whoever allows it, and gives its token once", async () => {
    const zach = await setUp();
    const sam = await invite(zach);
    const { secret, code: shown } = await ask();
    expect(shown).toMatch(/^[B-Z]{4}-[B-Z]{4}$/);
    expect((await take(secret)).json()).toEqual({ status: "waiting" });
    expect((await call("GET", `/devices/requests/${shown}`, sam.session)).json()).toEqual({ name: "laptop" });
    expect((await answer(sam.session, shown.toLowerCase().replace("-", ""), { allow: true, name: "work laptop" })).statusCode).toBe(200);
    // Nobody else can answer it now, and nothing is added before the device asks.
    expect(code(await answer(zach, shown, { allow: true }))).toEqual([404, "request_ended"]);
    expect((await call("GET", "/devices", sam.session)).json().devices).toEqual([]);

    const reply = (await take(secret)).json();
    expect(reply).toMatchObject({ status: "allowed", name: "work laptop" });
    expect((await call("GET", "/timer-tasks", { authorization: `Bearer ${reply.token}` })).statusCode).toBe(200);
    expect((await call("GET", "/devices", sam.session)).json().devices).toMatchObject([{ name: "work laptop" }]);
    expect((await call("GET", "/devices", zach)).json().devices).toEqual([]);
    expect(code(await take(secret))).toEqual([401, "request_ended"]);
  });

  it("gives nothing for a refusal, after 10 minutes, for the code alone, or once the account is off", async () => {
    const zach = await setUp();
    const sam = await invite(zach);
    const refused = await ask();
    await answer(sam.session, refused.code, { allow: false });
    expect((await take(refused.secret)).json()).toEqual({ status: "refused" });

    const late = await ask();
    await answer(sam.session, late.code, { allow: true });
    now += 10 * MIN;
    expect(code(await take(late.secret))).toEqual([401, "request_ended"]);
    expect(code(await take(late.code))).toEqual([401, "request_ended"]);

    const off = await ask();
    await answer(sam.session, off.code, { allow: true });
    await call("PUT", `/people/${sam.id}`, zach, { disabled: true });
    expect(code(await take(off.secret))).toEqual([401, "request_ended"]);
  });

  it("only a signed-in person can look at one or answer it, and not by guessing", async () => {
    const zach = await setUp();
    const { token } = (await call("POST", "/devices", zach, { name: "x" })).json();
    const { code: shown, secret } = await ask();
    const device = { authorization: `Bearer ${token}` };
    for (const [who, status] of [[{}, 401], [device, 403]] as const) {
      expect((await call("GET", `/devices/requests/${shown}`, who)).statusCode).toBe(status);
      expect((await answer(who, shown, { allow: true })).statusCode).toBe(status);
    }
    expect((await take(secret)).json()).toEqual({ status: "waiting" });
    let last = 404;
    for (let i = 0; i < 30 && last === 404; i++) last = (await call("GET", "/devices/requests/BBBB-BBBB", zach)).statusCode;
    expect(last).toBe(429);
  });
});

it("a gap that VS Code fills counts once, between the accepted time around it", async () => {
  const zach = await setUp();
  const { token } = (await call("POST", "/devices", zach, { name: "laptop" })).json();
  const device = { authorization: `Bearer ${token}` };
  const minutes = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => event(`e${from + i}`, from + i));
  await call("POST", "/events", device, { events: [...minutes(0, 30), ...minutes(75, 100)] });
  const range = `from=${T0 - DAY / 4}&to=${T0 + DAY / 4}`;
  const times = async () => {
    const { drafts, entries } = (await call("GET", `/review?${range}`, zach)).json();
    return [...drafts, ...entries].map((item) => [item.context.key, Math.round((item.start - T0) / MIN), Math.round((item.end - T0) / MIN)]).sort((a, b) => a[1] - b[1]);
  };
  const repo = "github.com/owner/repo";
  expect(await times()).toEqual([[repo, 0, 30], [repo, 75, 100]]);
  const mark = { timeZone: "UTC", actor: { type: "person" } };
  const marks = [
    { ...mark, id: "a", at: T0 + 30 * MIN + 1, kind: "start", context: { key: "Call" } },
    { ...mark, id: "b", at: T0 + 75 * MIN - 1, kind: "stop" },
  ];
  // Sent again, as after a lost answer.
  for (let i = 0; i < 2; i++) expect((await call("POST", "/marks", device, { marks })).statusCode).toBe(200);
  expect(await times()).toEqual([[repo, 0, 30], ["Call", 30, 75], [repo, 75, 100]]);
});

it("devices are added and removed by the server's clock", async () => {
  const zach = await setUp();
  const sam = await invite(zach);
  const times = (id: string) => store.listDevices().filter((device) => device.id === id).map(({ createdAt, revokedAt }) => [createdAt, revokedAt]);
  const added = now;

  const own = (await call("POST", "/devices", sam.session, { name: "laptop" })).json().device.id as string;
  const { secret, code: shown } = (await call("POST", "/auth/requests", {}, { name: "desktop" })).json();
  await call("POST", `/devices/requests/${shown}`, sam.session, { allow: true });
  expect((await call("POST", "/auth/requests/token", {}, { secret })).statusCode).toBe(200);
  const paired = store.listDevices().find(({ name }) => name === "desktop")!.id;
  expect([times(own), times(paired)]).toEqual([[[added, null]], [[added, null]]]);

  now += 5 * MIN;
  expect((await call("DELETE", `/devices/${own}`, sam.session)).statusCode).toBe(200);
  now += 5 * MIN;
  expect((await call("DELETE", `/people/${sam.id}/devices/${paired}`, zach)).statusCode).toBe(200);
  expect([times(own), times(paired)]).toEqual([[[added, added + 5 * MIN]], [[added, added + 10 * MIN]]]);
});
