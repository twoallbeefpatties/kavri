import type { FastifyInstance } from "fastify";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../server/src/app.js";
import { Store } from "../../server/src/store.js";
import { run } from "../src/cli.js";
import { systemKeychain, type Keychain } from "../src/keychain.js";

const MIN = 60_000;
const T0 = Date.UTC(2026, 0, 5, 15);
let folder: string;
let store: Store;
let app: FastifyInstance;
let url: string;
let token: string;
let now: number;
let env: Record<string, string | undefined>;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "kavri-cli-"));
  now = T0;
  store = new Store(":memory:");
  app = await buildApp({ store, now: () => now, version: "0.3.0" });
  url = await app.listen({ host: "127.0.0.1", port: 0 });
  token = store.createDevice("laptop").token;
  env = { KAVRI_HOME: join(folder, "home"), KAVRI_URL: url, KAVRI_TOKEN: token };
});

afterEach(async () => {
  await app.close();
  store.close();
  await rm(folder, { recursive: true, force: true });
});

async function kavri(args: string[], extra: { cwd?: string; typed?: string; open?: (page: string) => void; version?: string; keychain?: Keychain } = {}) {
  let out = "";
  let err = "";
  const code = await run(args, {
    env,
    cwd: extra.cwd ?? folder,
    out: (text) => (out += text),
    err: (text) => (err += text),
    readToken: async () => extra.typed ?? "",
    now: () => now,
    ...(extra.open && { open: extra.open }),
    keychain: extra.keychain,
    ...(extra.version && { version: extra.version }),
  });
  return { code, out, err, json: args.includes("--json") ? JSON.parse(out) : undefined };
}
const later = (minutes: number) => (now += minutes * MIN);
const offline = () => (env.KAVRI_URL = "http://127.0.0.1:1");
const online = () => (env.KAVRI_URL = url);

describe("timers", () => {
  it("starts, shows, switches, and stops", async () => {
    expect(await kavri(["start", "Client", "call"])).toMatchObject({ code: 0, out: "Started Client call" });
    later(65);
    expect((await kavri(["status"])).out).toMatch(/^Client call, 1h 05m since /);
    expect((await kavri(["start", "Review", "--branch", "fix"])).out).toBe(
      "Stopped Client call after 1h 05m\nStarted Review (fix)",
    );
    later(5);
    expect((await kavri(["stop"])).out).toBe("Stopped Review (fix) after 5m");
    later(1);
    expect(await kavri(["stop"])).toMatchObject({ code: 0, out: "No timer was running" });
    expect(await kavri(["status"])).toMatchObject({ code: 0, out: "No timer is running" });
  });

  it("prints JSON for scripts", async () => {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const timer = { label: "app", branch: "x", actor: { type: "person" }, start: T0, timeZone };
    expect((await kavri(["start", "app", "--branch", "x", "--json"])).json).toEqual({
      timer,
      stopped: null,
      uploaded: true,
      waiting: 0,
    });
    later(2);
    expect((await kavri(["status", "--json"])).json).toEqual({
      timer: { ...timer, durationMs: 2 * MIN },
      online: true,
      waiting: 0,
    });
    expect((await kavri(["stop", "--json"])).json).toEqual({
      stopped: { ...timer, end: T0 + 2 * MIN, durationMs: 2 * MIN },
      uploaded: true,
      waiting: 0,
    });
  });

  it("uses the repo and branch of the folder, without credentials", async () => {
    const repo = join(folder, "demo");
    await mkdir(join(repo, "deep"), { recursive: true });
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
    git("init", "-b", "feature/x");
    expect((await kavri(["start"], { cwd: repo })).out).toBe("Started local/demo (feature/x)");
    later(1);
    git("remote", "add", "origin", "https://user:secret@github.com/Owner/Demo.git");
    expect((await kavri(["start"], { cwd: join(repo, "deep") })).out).toContain(
      "Started github.com/owner/demo (feature/x)",
    );
  });

  it("tells the server which first commit a repo has, but not for a typed label", async () => {
    const user = store.createUser({ name: "Zach", email: "zach@example.com", role: "owner", passwordHash: "x" }, now)!;
    env.KAVRI_TOKEN = store.createDevice("mine", user.id).token;
    const repo = join(folder, "demo");
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo, stdio: "pipe" });
    git("init");
    git("commit", "--allow-empty", "-m", "one");
    await kavri(["start", "Client", "call"], { cwd: repo });
    expect(store.repos.of(user.id)).toEqual([]);
    await kavri(["start"], { cwd: repo });
    expect(store.repos.of(user.id)).toEqual([{ key: "local/demo", firstCommit: git("rev-parse", "HEAD").toString().trim() }]);
  });

  it("keeps an agent's timer apart", async () => {
    await kavri(["start", "mine"]);
    later(1);
    expect((await kavri(["start", "theirs", "--agent", "builder"])).out).toBe("Started theirs");
    expect((await kavri(["status", "--json"])).json.timer.label).toBe("mine");
    expect((await kavri(["status", "--agent", "builder", "--json"])).json.timer.label).toBe("theirs");
  });

  it("says so when the clock is too far ahead to count", async () => {
    const ahead = await run(["start", "app"], {
      env,
      cwd: folder,
      out: () => {},
      err: () => {},
      readToken: async () => "",
      now: () => T0 + 60 * MIN,
    });
    expect(ahead).toBe(1);
  });
});

it("adds notes", async () => {
  expect(await kavri(["note", "Fixed", "rounding"])).toMatchObject({ code: 0, out: "Noted" });
  expect(store.notesBetween(null, 0, T0 * 2)).toMatchObject([{ at: T0, text: "Fixed rounding" }]);
});

describe("without a server", () => {
  it("keeps everything and uploads it with the right times later", async () => {
    offline();
    expect(await kavri(["start", "Train", "work"])).toMatchObject({
      code: 0,
      out: "Started Train work\nCould not reach the server. Saved here, and sent by the next command that gets through.",
    });
    later(30);
    expect(await kavri(["status", "--json"])).toMatchObject({
      code: 1,
      json: { online: false, waiting: 1, problem: "unavailable", timer: { label: "Train work", durationMs: 30 * MIN } },
    });
    await kavri(["note", "Tunnel"]);
    expect((await kavri(["stop"])).out).toContain("Stopped Train work after 30m");
    expect(store.timerMarks(null)).toEqual([]);

    online();
    later(60);
    expect((await kavri(["status", "--json"])).json).toEqual({ timer: null, online: true, waiting: 0 });
    expect(store.timerMarks(null).map((mark) => [mark.kind, mark.at])).toEqual([["start", T0], ["stop", T0 + 30 * MIN]]);
    expect(store.notesBetween(null, 0, T0 * 2)).toHaveLength(1);
  });

  it("never ends a timer of another device with a stop made offline", async () => {
    offline();
    await kavri(["start", "Train"]);
    later(60);
    await kavri(["stop"]);
    store.addMarks(store.createDevice("web").device.id, [{ id: "w", kind: "start", at: T0 + 30 * MIN, timeZone: "UTC", actor: { type: "person" }, context: { key: "Desk" } }], now);
    online();
    expect((await kavri(["status", "--json"])).json).toMatchObject({ waiting: 0, timer: { label: "Desk", start: T0 + 30 * MIN } });
  });

  it("saves a stop for a timer started elsewhere", async () => {
    await kavri(["start", "app"]);
    offline();
    later(10);
    expect((await kavri(["stop"])).out).toMatch(/^Stop saved\n/);
    online();
    later(10);
    await kavri(["status"]);
    expect(store.timerMarks(null).at(-1)).toMatchObject({ kind: "stop", at: T0 + 10 * MIN });
  });

  it("keeps records before connecting, and when the token is refused", async () => {
    env.KAVRI_TOKEN = undefined;
    expect(await kavri(["start", "a", "--json"])).toMatchObject({ code: 0, json: { problem: "not_connected", waiting: 1 } });
    env.KAVRI_TOKEN = "wrong";
    later(1);
    expect(await kavri(["stop", "--json"])).toMatchObject({ code: 0, json: { problem: "unauthorized", waiting: 2 } });
  });
});

describe("connect", () => {
  beforeEach(() => {
    env = { KAVRI_HOME: join(folder, "home") };
  });

  it("saves a token that works, privately, and never prints it", async () => {
    const { code, out, err } = await kavri(["connect", url, "--with-token", "--no-keychain"], { typed: ` ${token}\n` });
    expect([code, out]).toEqual([0, `Connected to ${url}\nThe token is in ${join(folder, "home")}, in a file for your user only. It is not encrypted.`]);
    expect(out + err).not.toContain(token);
    const path = join(folder, "home", "config.json");
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ url, keychain: false, token });
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await kavri(["status"])).out).toBe("No timer is running");
  });

  it("keeps the token in the keychain, and loses nothing while it is locked", async () => {
    const kept = new Map<string, string>();
    let locked = false;
    const keychain: Keychain = {
      read: async (account) => {
        if (locked) throw new Error("locked");
        return kept.get(account);
      },
      write: async (account, secret) => void kept.set(account, secret),
    };
    expect((await kavri(["connect", url, "--with-token"], { typed: token, keychain })).out).toContain("in this computer's keychain");
    const path = join(folder, "home", "config.json");
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ url, keychain: true });
    expect(kept.get(join(folder, "home"))).toBe(token);

    locked = true;
    expect(await kavri(["start", "app", "--json"], { keychain })).toMatchObject({ code: 0, json: { uploaded: false, waiting: 1, problem: "locked" } });
    const waits = join(folder, "home", "marks", "waiting");
    const [saved] = await readdir(waits);
    expect(await readFile(join(waits, saved!), "utf8")).not.toContain("app");
    expect((await kavri(["tasks"], { keychain })).err).toContain("Unlock it");
    locked = false;
    later(1);
    expect((await kavri(["status", "--json"], { keychain })).json).toMatchObject({ online: true, waiting: 0, timer: { label: "app" } });

    expect((await kavri(["connect", url, "--no-keychain", "--with-token"], { typed: token, keychain })).code).toBe(0);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ url, keychain: false, token });
    expect((await kavri(["status", "--no-keychain"])).code).toBe(2);
  });

  it("signs in on the server's page, and never prints the token or the secret", async () => {
    const person = store.createUser({ name: "Ann", email: "ann@example.com", role: "owner", passwordHash: "x" }, T0)!;
    const session = store.signIn(person.id, T0);
    const answer = (allow: boolean) => (page: string) => {
      expect(page).toMatch(new RegExp(`^${url}/#connect=[A-Z]{4}-[A-Z]{4}$`));
      void app.inject({ method: "POST", url: `/v1/devices/requests/${page.split("=")[1]}`, headers: { cookie: `kavri_session=${session}`, host: new URL(url).host, origin: url }, payload: { allow } });
    };
    expect((await kavri(["connect", url, "--no-keychain"], { open: answer(false) })).err).toContain("It was refused in the web app.");
    const { code, out, err } = await kavri(["connect", url, "--no-keychain"], { open: answer(true) });
    expect([code, out.split("\n")[0]]).toEqual([0, `Connected to ${url}`]);
    const { token: saved } = JSON.parse(await readFile(join(folder, "home", "config.json"), "utf8"));
    expect(saved).toMatch(/^kavri_/);
    expect(out + err).not.toContain(saved);
    expect((await kavri(["status"])).out).toBe("No timer is running");
  });

  it("points out a token from an older version", async () => {
    const keychain: Keychain = { read: async () => undefined, write: async () => {} };
    await mkdir(join(folder, "home"), { recursive: true });
    await writeFile(join(folder, "home", "config.json"), JSON.stringify({ url, token }));
    const hint = `run kavri connect ${url}`;
    expect((await kavri(["status"], { keychain })).out).toContain(hint);
    expect((await kavri(["status"])).out).not.toContain(hint);
  });

  it("never puts the token in a file because a keychain is missing or fails", async () => {
    const broken: (Keychain | undefined)[] = [
      undefined,
      { read: async () => undefined, write: async () => {} },
      { read: async () => token, write: async () => { throw new Error("no"); } },
    ];
    for (const keychain of broken) {
      const { code, err } = await kavri(["connect", url, "--with-token"], { typed: token, ...(keychain && { keychain }) });
      expect([code, err]).toEqual([1, expect.stringContaining("--no-keychain")]);
      await expect(readFile(join(folder, "home", "config.json"), "utf8")).rejects.toThrow();
    }
  });

  it("refuses to send anything over an address that is not encrypted", async () => {
    const { code, err } = await kavri(["connect", "http://kavri.example.com", "--no-keychain"]);
    expect([code, err]).toEqual([2, expect.stringContaining("https://")]);
  });

  it.skipIf(process.platform !== "win32")("Windows encrypts the token, and gives it back", async () => {
    const keychain = systemKeychain()!;
    const account = join(folder, "kavri");
    await keychain.write(account, token);
    expect(await readFile(`${account}.token`, "utf8")).not.toContain(token);
    expect(await keychain.read(account)).toBe(token);
  }, 60_000);

  it("never gives the system's program a token as an argument", async () => {
    for (const platform of ["linux", "darwin"]) {
      const asked: { args: string[]; input?: string }[] = [];
      const keychain = systemKeychain(platform, async (_program, args, input) => {
        asked.push({ args, ...(input !== undefined && { input }) });
        return `${token}\n`;
      })!;
      await keychain.write("/home/me", token);
      expect(await keychain.read("/home/me")).toBe(token);
      expect(asked[0]!.input).toContain(token);
      expect(asked.flatMap(({ args }) => args).join()).not.toContain(token);
    }
    await expect(systemKeychain("darwin", async () => "")!.write('a"b', token)).rejects.toThrow();
    const asked: string[] = [];
    const windows = systemKeychain("win32", async (_program, args) => (asked.push(args.join()), "AQAAANCMnd8BFdER"))!;
    await windows.write(join(folder, "kavri"), token);
    expect(asked.join()).not.toContain(token);
    expect(await readFile(join(folder, "kavri.token"), "utf8")).toBe("AQAAANCMnd8BFdER");
    await expect(systemKeychain("win32", async () => token)!.write(join(folder, "kavri"), token)).rejects.toThrow();
  });

  it("does not save a token the server refuses", async () => {
    expect(await kavri(["connect", url, "--with-token", "--no-keychain"], { typed: "wrong" })).toMatchObject({ code: 1 });
    expect((await kavri(["status", "--json"])).json.problem).toBe("not_connected");
  });

  it("refuses bad addresses and does not quote a damaged file", async () => {
    expect((await kavri(["connect", "ftp://x"], {})).code).toBe(2);
    await mkdir(join(folder, "home"), { recursive: true });
    await writeFile(join(folder, "home", "config.json"), `{"token":"${token}`);
    const { code, err } = await kavri(["status"]);
    expect(code).toBe(1);
    expect(err).toContain("is damaged");
    expect(err).not.toContain(token);
  });
});

it.each([
  [[]],
  [["pause"]],
  [["note"]],
  [["note", "x".repeat(2001)]],
  [["start"]],
  [["stop", "now"]],
  [["start", "--branch", "x"]],
  [["start", "x", "--agent", " "]],
  [["status", "--what"]],
])("explains wrong use and records nothing: %j", async (args) => {
  expect((await kavri(args)).code).toBe(2);
  expect((await kavri([...args, "--json"])).json.error.code).toBe("usage");
  expect((await kavri(["status", "--json"])).json).toEqual({ timer: null, online: true, waiting: 0 });
  expect(store.timerMarks(null)).toEqual([]);
});

it("does not let a label control the terminal", async () => {
  await kavri(["start", "evil\u001b]0;title\u0007\u001b[2J"]);
  expect((await kavri(["status"])).out).toMatch(/^evil\]0;title\[2J, /);
  await kavri(["start", "a\nNo timer is running"]);
  expect((await kavri(["status"])).out).not.toContain("\n");
});

describe("tasks", () => {
  let taskId: string;
  beforeEach(() => {
    const projectId = store.work.addProject({ name: "Booking site", repos: ["github.com/o/booking"] }, now);
    taskId = store.work.addTask(null, { name: "Reminders", projectId, column: "doing" }, now);
    store.work.addTask(null, { name: "Old", projectId, column: "done" }, now);
  });

  it("lists open tasks and starts a timer for one", async () => {
    expect(await kavri(["tasks"])).toMatchObject({ code: 0, out: "BOOK-1  Reminders  (Booking site, in progress)" });
    expect((await kavri(["start", "--task", "book-1"])).out).toBe("Started github.com/o/booking for BOOK-1 Reminders");
    expect(store.timerMarks(null)).toMatchObject([{ kind: "start", taskId }]);
    later(5);
    expect((await kavri(["status"])).out).toMatch(/^github.com\/o\/booking for BOOK-1 Reminders, 5m since /);
    expect((await kavri(["start", "Client", "call", "--task", "BOOK-1", "--json"])).json).toMatchObject({
      timer: { label: "Client call", task: { key: "BOOK-1", name: "Reminders" } },
    });
  });

  it("names the task of a timer started elsewhere", async () => {
    const context = { key: "app" };
    store.addMarks(store.createDevice("web").device.id, [{ id: "w", kind: "start", at: now, timeZone: "UTC", actor: { type: "person" }, context, taskId }], now);
    expect((await kavri(["status"])).out).toMatch(/^app for BOOK-1 Reminders, /);
  });

  it("starts one it has seen while offline, and never one it has not", async () => {
    offline();
    expect(await kavri(["start", "--task", "BOOK-1"])).toMatchObject({ code: 1, err: expect.stringContaining("not one this computer has seen") });
    online();
    await kavri(["tasks"]);
    env.KAVRI_URL = "http://127.0.0.1:2";
    expect((await kavri(["start", "--task", "BOOK-1"])).code).toBe(1);
    online();
    await app.close();
    expect((await kavri(["start", "--task", "BOOK-1"])).out).toMatch(/^Started github.com\/o\/booking for BOOK-1 Reminders\nCould not reach/);
    expect((await kavri(["tasks"]))).toMatchObject({ code: 1, out: expect.stringContaining("last seen") });
  });

  it("explains what went wrong", async () => {
    expect(await kavri(["start", "--task", "BOOK-9"])).toMatchObject({ code: 1, err: expect.stringContaining("no task called BOOK-9") });
    expect((await kavri(["stop", "--task", "BOOK-1"])).code).toBe(2);
  });
});

describe("what cannot be uploaded", () => {
  const person = async () => {
    const user = store.createUser({ name: "Ann", email: "ann@example.com", role: "owner", passwordHash: "x" }, now)!;
    await mkdir(join(folder, "home"), { recursive: true });
    await writeFile(join(folder, "home", "config.json"), JSON.stringify({ url, keychain: false, token: store.createDevice("mine", user.id).token }));
    return user.id;
  };

  it("never goes up with another token from the environment", async () => {
    const id = await person();
    env.KAVRI_TOKEN = undefined;
    offline();
    expect((await kavri(["note", "Mine"])).code).toBe(0);
    online();
    env.KAVRI_TOKEN = token;
    expect((await kavri(["status", "--json"])).json).toMatchObject({ online: true, waiting: 0 });
    expect(store.notesBetween(null, 0, T0 * 2)).toEqual([]);
    env.KAVRI_TOKEN = undefined;
    await kavri(["status"]);
    expect(store.notesBetween(id, 0, T0 * 2)).toMatchObject([{ text: "Mine" }]);
  });

  it("does not hold up the rest when an agent's token is used for the person", async () => {
    const id = await person();
    env.KAVRI_TOKEN = store.createDevice("claude", id, { id: "claude", forPerson: false, expiresAt: Date.now() + 86_400_000 }).token;
    expect(await kavri(["note", "hi", "--json"])).toMatchObject({ code: 1, json: { uploaded: false, refused: 1, waiting: 0 } });
    expect(await kavri(["start", "app", "--agent", "claude"])).toMatchObject({ code: 0, out: "Started app" });
  });

  it("says that a stop from a clock that is ahead does not count", async () => {
    await kavri(["start", "app"]);
    const real = now;
    const ahead = await run(["stop"], { env, cwd: folder, out: () => {}, err: () => {}, readToken: async () => "", now: () => real + 10 * MIN });
    expect(ahead).toBe(1);
  });

  it("does not send the saved token over plain HTTP", async () => {
    await person();
    env.KAVRI_TOKEN = undefined;
    env.KAVRI_URL = "http://nas.example.com:4170";
    expect((await kavri(["status"])).err).toContain("https://");
  });
});

describe("versions", () => {
  it("shows its own", async () => {
    expect(await kavri(["--version"])).toMatchObject({ code: 0, out: "0.0.1" });
  });

  it("says in status when it or the server is old", async () => {
    const url = (release: string) => `https://github.com/twoallbeefpatties/kavri/releases/tag/v${release}`;
    expect((await kavri(["status"], { version: "0.2.0" })).out).toBe(
      `No timer is running\nVersion 0.3.0 of the kavri command is out. You have 0.2.0. See ${url("0.3.0")}`,
    );
    expect((await kavri(["status", "--json"], { version: "0.4.0" })).json.update).toEqual({
      text: "The server has version 0.3.0, older than the kavri command (0.4.0). Update the server.",
      url: url("0.4.0"),
    });
    expect((await kavri(["status", "--json"], { version: "0.3.0" })).json).not.toHaveProperty("update");
  });
});
