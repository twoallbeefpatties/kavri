import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../server/src/app.js";
import { Store } from "../../server/src/store.js";
import { run } from "../src/cli.js";

const MIN = 60_000;
const DAY = 86_400_000;
/** A Wednesday, at noon wherever the test runs. */
const NOW = new Date(2026, 0, 7, 12).getTime();
const HERE = { type: "person" as const };
let store: Store;
let app: FastifyInstance;
let url: string;
let now: number;
let me: string;
let laptop: string;

beforeEach(async () => {
  now = NOW;
  store = new Store(":memory:");
  app = await buildApp({ store, now: () => now });
  url = await app.listen({ host: "127.0.0.1", port: 0 });
  me = store.createUser({ name: "Zach", email: "z@example.com", role: "owner", passwordHash: "x" }, NOW)!.id;
  laptop = store.createDevice("laptop", me).device.id;
});
afterEach(async () => {
  await app.close();
  store.close();
});

const agent = (forPerson = false, expiresAt = NOW + DAY) => store.createDevice("claude", me, { id: "claude", forPerson, expiresAt }).token;

/** Everything goes through the real command, as an agent would run it. */
async function talk(token: string | undefined, messages: object[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(["mcp"], {
    env: { KAVRI_HOME: "/nonexistent", KAVRI_URL: url, KAVRI_TOKEN: token },
    cwd: "/",
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    readToken: async () => "",
    now: () => now,
    lines: async function* () {
      for (const message of messages) yield JSON.stringify({ jsonrpc: "2.0", ...message });
    },
  });
  return { code, err: err.join("\n"), replies: out.map((line) => JSON.parse(line)) };
}
const use = async (token: string, name: string, args: object = {}) => {
  const [{ result, error }] = (await talk(token, [{ id: 1, method: "tools/call", params: { name, arguments: args } }])).replies;
  if (error) return error;
  return result.isError ? result.content[0].text : JSON.parse(result.content[0].text);
};
const names = async (token: string) => (await talk(token, [{ id: 1, method: "tools/list" }])).replies[0].result.tools;

describe("the protocol", () => {
  it("works with clients that shake hands, and with newer ones that do not", async () => {
    const meta = (version: string) => ({ _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} } });
    const { replies } = await talk(agent(), [
      { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } },
      { method: "notifications/initialized" },
      { id: 2, method: "ping" },
      { id: 3, method: "initialize", params: { protocolVersion: "1999-01-01" } },
      { id: "four", method: "server/discover", params: meta("2026-07-28") },
      { id: 5, method: "tools/list", params: meta("1900-01-01") },
      { id: 6, method: "prompts/list" },
    ]);
    expect(replies.map(({ id }) => id)).toEqual([1, 2, 3, "four", 5, 6]);
    expect(replies[0].result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "kavri" } });
    expect(replies[2].result.protocolVersion).toBe("2025-11-25");
    expect(replies[3].result).toMatchObject({ resultType: "complete", supportedVersions: expect.arrayContaining(["2026-07-28"]), cacheScope: "private" });
    expect(replies[4].error).toMatchObject({ code: -32022, data: { requested: "1900-01-01" } });
    expect(replies[5].error.code).toBe(-32601);
  });

  it("needs a token of its own, and never uses a person's", async () => {
    expect(await talk(undefined, [])).toMatchObject({ code: 2, err: expect.stringContaining("KAVRI_TOKEN") });
    expect(await use(store.createDevice("mine", me).token, "get_timer")).toContain("belongs to a person's device");
    expect(await use(agent(false, NOW), "get_timer")).toContain("did not accept the token");
  });

  it("explains wrong arguments, and says when nothing was saved", async () => {
    const token = agent();
    expect(await use(token, "log_time", { minutes: 0 })).toContain("minutes is not right");
    expect(await use(token, "log_time", {})).toBe("minutes is missing.");
    expect(await use(token, "get_time", { from: "2026-01-99" })).toBe("There is no 2026-01-99.");
    expect(await use(token, "start_timer", { constructor: "x" })).toContain("no argument called constructor");
    expect(await use(token, "delete_time")).toMatchObject({ code: -32602 });
    url = "http://127.0.0.1:1";
    expect(await use(token, "add_note", { text: "hi" })).toBe("Could not reach the server. Nothing was saved.");
  });
});

describe("the tools", () => {
  it("track the agent's own time, apart from the person's", async () => {
    const token = agent();
    expect(await use(token, "start_timer")).toContain("not in a git repo");
    expect(await use(token, "start_timer", { label: "app" })).toEqual({ started: "app", whose: "agent" });
    now += 10 * MIN;
    expect(await use(token, "get_timer")).toMatchObject({ yours: { label: "app", time: "0h 10m" }, person: null });
    expect(await use(token, "log_time", { minutes: 5, label: "app" })).toContain("timer is running");
    expect(await use(token, "stop_timer")).toMatchObject({ stopped: "app", time: "0h 10m" });
    now += 10 * MIN;
    expect(await use(token, "log_time", { minutes: 15, label: "docs" })).toContain("count some time twice");
    expect(await use(token, "log_time", { minutes: 5, label: "docs" })).toEqual({ logged: "docs", time: "0h 05m" });
    const time = await use(token, "get_time");
    expect(time.person.total).toBe("0h 00m");
    expect(time.agents.claude).toMatchObject({ total: "0h 15m", byProject: { app: "0h 10m", docs: "0h 05m" } });
  });

  it("answer what the person did this week, with names", async () => {
    const client = store.work.addClient({ name: "Acme" }, NOW);
    const projectId = store.work.addProject({ name: "Booking", clientId: client, repos: ["app"] }, NOW);
    store.work.addTask(me, { name: "Reminders", projectId, personId: me }, NOW);
    const monday = NOW - 2 * DAY;
    store.addEvents(laptop, [0, 10, 20, 30].map((minute) => ({ id: `e${minute}`, at: monday + minute * MIN, timeZone: "UTC", actor: HERE, context: { key: "app" } })), monday + 30 * MIN);
    store.addMarks(laptop, [{ id: "n", kind: "note", at: monday, timeZone: "UTC", actor: HERE, text: "Paired" }], monday);
    const token = agent();
    const week = await use(token, "get_time", { period: "this_week" });
    expect(week.person).toMatchObject({ total: "0h 30m", byProject: { Booking: "0h 30m" } });
    expect(week.notes).toMatchObject([{ text: "Paired" }]);
    expect((await use(token, "get_time", { period: "yesterday" })).person.total).toBe("0h 00m");
    expect((await use(token, "get_time", { from: "2026-01-05" })).person.total).toBe("0h 30m");
    expect(await use(token, "get_time", { from: "2025-06-01" })).toContain("only the last 35 days");
    expect((await use(token, "list_tasks")).tasks).toMatchObject([{ name: "Reminders", project: "Booking", givenToPerson: true }]);
  });

  it("touch the person's timer only if they allowed it", async () => {
    const [shy, trusted] = [agent(), agent(true)];
    const start = (tools: { name: string }[]) => JSON.stringify(tools.find(({ name }) => name === "start_timer"));
    expect(start(await names(shy))).not.toContain("person's timer");
    expect(start(await names(trusted))).toContain("person's timer");
    expect(await use(shy, "start_timer", { label: "app", whose: "person" })).toContain("no argument called whose");
    expect(await use(trusted, "start_timer", { label: "app", whose: "person" })).toEqual({ started: "app", whose: "person" });
    expect(await use(trusted, "get_timer")).toMatchObject({ yours: null, person: { label: "app" } });
  });
});
