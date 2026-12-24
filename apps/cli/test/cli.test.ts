import type { FastifyInstance } from "fastify";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../server/src/app.js";
import { Store } from "../../server/src/store.js";
import { run } from "../src/cli.js";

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
  folder = await mkdtemp(join(tmpdir(), "tymora-cli-"));
  now = T0;
  store = new Store(":memory:");
  app = await buildApp({ store, now: () => now });
  url = await app.listen({ host: "127.0.0.1", port: 0 });
  token = store.createDevice("laptop").token;
  env = { TYMORA_HOME: join(folder, "home"), TYMORA_URL: url, TYMORA_TOKEN: token };
});

afterEach(async () => {
  await app.close();
  store.close();
  await rm(folder, { recursive: true, force: true });
});

async function tymora(args: string[], extra: { cwd?: string; typed?: string } = {}) {
  let out = "";
  let err = "";
  const code = await run(args, {
    env,
    cwd: extra.cwd ?? folder,
    out: (text) => (out += text),
    err: (text) => (err += text),
    readToken: async () => extra.typed ?? "",
    now: () => now,
  });
  return { code, out, err, json: args.includes("--json") ? JSON.parse(out) : undefined };
}
const later = (minutes: number) => (now += minutes * MIN);
const offline = () => (env.TYMORA_URL = "http://127.0.0.1:1");
const online = () => (env.TYMORA_URL = url);

describe("timers", () => {
  it("starts, shows, switches, and stops", async () => {
    expect(await tymora(["start", "Client", "call"])).toMatchObject({ code: 0, out: "Started Client call" });
    later(65);
    expect((await tymora(["status"])).out).toMatch(/^Client call, 1h 05m since /);
    expect((await tymora(["start", "Review", "--branch", "fix"])).out).toBe(
      "Stopped Client call after 1h 05m\nStarted Review (fix)",
    );
    later(5);
    expect((await tymora(["stop"])).out).toBe("Stopped Review (fix) after 5m");
    later(1);
    expect(await tymora(["stop"])).toMatchObject({ code: 0, out: "No timer was running" });
    expect(await tymora(["status"])).toMatchObject({ code: 0, out: "No timer is running" });
  });

  it("prints JSON for scripts", async () => {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const timer = { label: "app", branch: "x", actor: { type: "person" }, start: T0, timeZone };
    expect((await tymora(["start", "app", "--branch", "x", "--json"])).json).toEqual({
      timer,
      stopped: null,
      uploaded: true,
      waiting: 0,
    });
    later(2);
    expect((await tymora(["status", "--json"])).json).toEqual({
      timer: { ...timer, durationMs: 2 * MIN },
      online: true,
      waiting: 0,
    });
    expect((await tymora(["stop", "--json"])).json).toEqual({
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
    expect((await tymora(["start"], { cwd: repo })).out).toBe("Started local/demo (feature/x)");
    later(1);
    git("remote", "add", "origin", "https://user:secret@github.com/Owner/Demo.git");
    expect((await tymora(["start"], { cwd: join(repo, "deep") })).out).toContain(
      "Started github.com/owner/demo (feature/x)",
    );
  });

  it("keeps an agent's timer apart", async () => {
    await tymora(["start", "mine"]);
    later(1);
    expect((await tymora(["start", "theirs", "--agent", "builder"])).out).toBe("Started theirs");
    expect((await tymora(["status", "--json"])).json.timer.label).toBe("mine");
    expect((await tymora(["status", "--agent", "builder", "--json"])).json.timer.label).toBe("theirs");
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
  expect(await tymora(["note", "Fixed", "rounding"])).toMatchObject({ code: 0, out: "Noted" });
  expect(store.notesBetween(null, 0, T0 * 2)).toMatchObject([{ at: T0, text: "Fixed rounding" }]);
});

describe("without a server", () => {
  it("keeps everything and uploads it with the right times later", async () => {
    offline();
    expect(await tymora(["start", "Train", "work"])).toMatchObject({
      code: 0,
      out: "Started Train work\nCould not reach the server. Saved here, and sent by the next command that gets through.",
    });
    later(30);
    expect(await tymora(["status", "--json"])).toMatchObject({
      code: 1,
      json: { online: false, waiting: 1, problem: "unavailable", timer: { label: "Train work", durationMs: 30 * MIN } },
    });
    await tymora(["note", "Tunnel"]);
    expect((await tymora(["stop"])).out).toContain("Stopped Train work after 30m");
    expect(store.timerMarks(null)).toEqual([]);

    online();
    later(60);
    expect((await tymora(["status", "--json"])).json).toEqual({ timer: null, online: true, waiting: 0 });
    expect(store.timerMarks(null).map((mark) => [mark.kind, mark.at])).toEqual([["start", T0], ["stop", T0 + 30 * MIN]]);
    expect(store.notesBetween(null, 0, T0 * 2)).toHaveLength(1);
  });

  it("saves a stop for a timer started elsewhere", async () => {
    await tymora(["start", "app"]);
    offline();
    later(10);
    expect((await tymora(["stop"])).out).toMatch(/^Stop saved\n/);
    online();
    later(10);
    await tymora(["status"]);
    expect(store.timerMarks(null).at(-1)).toMatchObject({ kind: "stop", at: T0 + 10 * MIN });
  });

  it("keeps records before connecting, and when the token is refused", async () => {
    env.TYMORA_TOKEN = undefined;
    expect(await tymora(["start", "a", "--json"])).toMatchObject({ code: 0, json: { problem: "not_connected", waiting: 1 } });
    env.TYMORA_TOKEN = "wrong";
    later(1);
    expect(await tymora(["stop", "--json"])).toMatchObject({ code: 0, json: { problem: "unauthorized", waiting: 2 } });
  });
});

describe("connect", () => {
  beforeEach(() => {
    env = { TYMORA_HOME: join(folder, "home") };
  });

  it("saves a token that works, privately, and never prints it", async () => {
    const { code, out, err } = await tymora(["connect", url], { typed: ` ${token}\n` });
    expect([code, out]).toEqual([0, `Connected to ${url}`]);
    expect(out + err).not.toContain(token);
    const path = join(folder, "home", "config.json");
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ url, token });
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await tymora(["status"])).out).toBe("No timer is running");
  });

  it("does not save a token the server refuses", async () => {
    expect(await tymora(["connect", url], { typed: "wrong" })).toMatchObject({ code: 1 });
    expect((await tymora(["status", "--json"])).json.problem).toBe("not_connected");
  });

  it("refuses bad addresses and does not quote a damaged file", async () => {
    expect((await tymora(["connect", "ftp://x"], { typed: "t" })).code).toBe(2);
    await mkdir(join(folder, "home"), { recursive: true });
    await writeFile(join(folder, "home", "config.json"), `{"token":"${token}`);
    const { code, err } = await tymora(["status"]);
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
  expect((await tymora(args)).code).toBe(2);
  expect((await tymora([...args, "--json"])).json.error.code).toBe("usage");
  expect((await tymora(["status", "--json"])).json).toEqual({ timer: null, online: true, waiting: 0 });
  expect(store.timerMarks(null)).toEqual([]);
});

it("does not let a label control the terminal", async () => {
  await tymora(["start", "evil\u001b]0;title\u0007\u001b[2J"]);
  expect((await tymora(["status"])).out).toMatch(/^evil\]0;title\[2J, /);
  await tymora(["start", "a\nNo timer is running"]);
  expect((await tymora(["status"])).out).not.toContain("\n");
});

describe("tasks", () => {
  let taskId: string;
  beforeEach(() => {
    const projectId = store.work.addProject({ name: "Booking site", repos: ["github.com/o/booking"] }, now);
    taskId = store.work.addTask({ name: "Reminders", projectId, column: "doing" }, now);
    store.work.addTask({ name: "Old", projectId, column: "done" }, now);
  });

  it("lists open tasks and starts a timer for one", async () => {
    expect(await tymora(["tasks"])).toMatchObject({ code: 0, out: "BOOK-1  Reminders  (Booking site, in progress)" });
    expect((await tymora(["start", "--task", "book-1"])).out).toBe("Started github.com/o/booking for BOOK-1 Reminders");
    expect(store.timerMarks(null)).toMatchObject([{ kind: "start", taskId }]);
    later(5);
    expect((await tymora(["status"])).out).toMatch(/^github.com\/o\/booking for BOOK-1 Reminders, 5m since /);
    expect((await tymora(["start", "Client", "call", "--task", "BOOK-1", "--json"])).json).toMatchObject({
      timer: { label: "Client call", task: { key: "BOOK-1", name: "Reminders" } },
    });
  });

  it("names the task of a timer started elsewhere", async () => {
    const context = { key: "app" };
    store.addMarks(store.createDevice("web").device.id, [{ id: "w", kind: "start", at: now, timeZone: "UTC", actor: { type: "person" }, context, taskId }], now);
    expect((await tymora(["status"])).out).toMatch(/^app for BOOK-1 Reminders, /);
  });

  it("starts one it has seen while offline, and never one it has not", async () => {
    offline();
    expect(await tymora(["start", "--task", "BOOK-1"])).toMatchObject({ code: 1, err: expect.stringContaining("not one this computer has seen") });
    online();
    await tymora(["tasks"]);
    env.TYMORA_URL = "http://127.0.0.1:2";
    expect((await tymora(["start", "--task", "BOOK-1"])).code).toBe(1);
    online();
    await app.close();
    expect((await tymora(["start", "--task", "BOOK-1"])).out).toMatch(/^Started github.com\/o\/booking for BOOK-1 Reminders\nCould not reach/);
    expect((await tymora(["tasks"]))).toMatchObject({ code: 1, out: expect.stringContaining("last seen") });
  });

  it("explains what went wrong", async () => {
    expect(await tymora(["start", "--task", "BOOK-9"])).toMatchObject({ code: 1, err: expect.stringContaining("no task called BOOK-9") });
    expect((await tymora(["stop", "--task", "BOOK-1"])).code).toBe(2);
  });
});
