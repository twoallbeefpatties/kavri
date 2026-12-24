import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { AskGitHub } from "../src/github.js";
import { Store } from "../src/store.js";

const DAY = 86_400_000;
const MONDAY = Date.UTC(2026, 0, 5);
const NOW = MONDAY + 2 * DAY;
type Headers = Record<string, string>;
let store: Store;
let app: FastifyInstance;
let sam: Headers;
let kim: Headers;
let samId: string;
let asked: { path: string; token: string }[];
let answer: AskGitHub;

const pull = (repo: string, number: number, merged: string, more: object = {}) => ({
  html_url: `https://github.com/${repo}/pull/${number}`, title: `Change ${number}`, pull_request: { merged_at: merged }, ...more,
});

beforeEach(async () => {
  store = new Store(":memory:");
  asked = [];
  answer = async (path) => {
    if (path === "/user") return { code: 200, body: { login: "sam" } };
    if (path === "/repos/me/app/issues/7") return { code: 200, body: { title: "Rounding" } };
    if (path.startsWith("/search/")) {
      return { code: 200, body: { items: [pull("Me/app", 12, "2026-01-05T10:00:00Z"), pull("secret/repo", 3, "2026-01-05T11:00:00Z"), pull("me/app", 9, "2025-12-01T10:00:00Z"), { html_url: "https://evil.example/me/app/pull/1", title: "x" }] } };
    }
    return { code: 404, body: {} };
  };
  app = await buildApp({ store, now: () => NOW, askGitHub: async (path, token) => (asked.push({ path, token }), token === "bad" ? { code: 401, body: {} } : answer(path, token)) });
  const add = (name: string) => {
    const { id } = store.createUser({ name, email: `${name}@example.com`, role: "owner", passwordHash: "x" }, NOW)!;
    store.addEvents(store.createDevice("laptop", id).device.id, [{ id: "a", at: MONDAY + 9 * 3_600_000, timeZone: "UTC", actor: { type: "person" }, context: { key: "github.com/me/app" } }], NOW);
    return { id, headers: { cookie: `kavri_session=${store.signIn(id, NOW)}` } };
  };
  const one = add("sam");
  [samId, sam, kim] = [one.id, one.headers, add("kim").headers];
});
afterEach(async () => {
  await app.close();
  store.close();
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, headers: Headers, payload?: object) =>
  app.inject({ method, url: `/v1${url}`, headers, ...(payload && { payload }) });
const code = (reply: Awaited<ReturnType<typeof call>>) => [reply.statusCode, reply.json().error?.code];
const merged = async (who: Headers) => (await call("GET", `/github/merged?from=${MONDAY}&to=${MONDAY + DAY}`, who)).json();

it("shows a person their own merged pull requests, from repos they record", async () => {
  expect(await merged(sam)).toEqual({ pulls: [], failed: false });
  const set = await call("PUT", "/me/github", sam, { token: "github_pat_1" });
  expect(set.json().github).toEqual({ login: "sam" });
  expect(set.body + (await call("GET", "/me", sam)).body + (await call("GET", "/export", sam)).body).not.toContain("github_pat_1");
  expect(await merged(sam)).toEqual({
    pulls: [{ issue: "Me/app#12", key: "github.com/Me/app", at: MONDAY + 10 * 3_600_000, title: "Change 12", url: "https://github.com/Me/app/issues/12" }],
    failed: false,
  });
  // Nobody else gets them, and they are not asked for again right away.
  expect(await merged(kim)).toEqual({ pulls: [], failed: false });
  await merged(sam);
  expect(asked.map(({ path }) => path.split("?")[0])).toEqual(["/user", "/search/issues"]);
  expect((await call("DELETE", "/me/github", sam)).json().github).toBeNull();
  expect([store.github(samId), await merged(sam)]).toEqual([undefined, { pulls: [], failed: false }]);
});

it("says when GitHub does not answer, and never repeats why", async () => {
  expect(code(await call("PUT", "/me/github", sam, { token: "bad" }))).toEqual([400, "bad_github"]);
  expect(store.github(samId)).toBeUndefined();
  await call("PUT", "/me/github", sam, { token: "github_pat_1" });
  answer = async () => {
    throw new Error("github_pat_1 leaked");
  };
  expect(await merged(sam)).toEqual({ pulls: [], failed: true });
  const reply = await call("GET", "/github/issue?issue=me/app%237", sam);
  expect([...code(reply), reply.body.includes("leaked")]).toEqual([409, "github_failed", false]);
});

it("links a task to an issue, and suggests it for a branch made from that issue", async () => {
  const projectId = (await call("POST", "/projects", sam, { name: "App" })).json().id;
  const add = (issue: string | null) => call("POST", "/tasks", sam, { name: "Rounding", projectId, issue });
  expect(code(await add("https://example.com/me/app/issues/7"))).toEqual([400, "bad_issue"]);
  const { id } = (await add("https://github.com/me/app/issues/7")).json();
  const task = async () => (await call("GET", "/catalog", sam)).json().tasks[0];
  expect((await task()).issue).toBe("me/app#7");
  const suggest = store.work.suggester(samId);
  expect(suggest({ key: "github.com/me/app", branch: "7-rounding" })).toEqual({ projectId, taskId: id });
  expect(suggest({ key: "github.com/me/other", branch: "7-rounding" })).toEqual({});
  await call("PUT", `/tasks/${id}`, sam, { name: "Round" });
  expect((await task()).issue).toBe("me/app#7");
  await call("PUT", `/tasks/${id}`, sam, { issue: null });
  expect((await task()).issue).toBeNull();
});

it("looks up the title of an issue with the person's own token", async () => {
  const look = (issue: string, who = sam) => call("GET", `/github/issue?issue=${encodeURIComponent(issue)}`, who);
  expect(code(await look("me/app#7"))).toEqual([409, "no_github"]);
  await call("PUT", "/me/github", sam, { token: "github_pat_1" });
  expect((await look("github.com/me/app/issues/7")).json()).toEqual({ issue: "me/app#7", title: "Rounding" });
  expect(code(await look("me/app#8"))).toEqual([404, "github_failed"]);
  expect(code(await look("../../user"))).toEqual([400, "bad_issue"]);
  expect(code(await look("me/app#7", kim))).toEqual([409, "no_github"]);
});
