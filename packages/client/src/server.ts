import type { Actor, NewEvent, NewMark, Review, SendResult, Timer, TimerTask } from "@kavri/core";

const TIMEOUT_MS = 15_000;
/** As long as the server keeps a request. */
const SIGN_IN_MS = 10 * 60_000;
/** Errors about the records themselves. Any other failure may be temporary, so it is retried. */
const REFUSED = new Set(["invalid_request", "invalid_time_zone", "invalid_actor", "invalid_mark"]);

export interface Connection {
  url: string;
  token: string;
  timeoutMs?: number;
  /** Told how far this computer's clock is ahead of the server's, below zero if it is behind. */
  onClock?: (aheadMs: number) => void;
  /** Told which release the server is. An older server, or one built from source, does not say. */
  onRelease?: (release: string) => void;
}

export function sendEvents(connection: Connection, events: readonly NewEvent[]): Promise<SendResult> {
  return send(connection, "events", events);
}

export async function sendMarks(connection: Connection, marks: readonly NewMark[]): Promise<SendResult> {
  const result = await send(connection, "marks", marks);
  if (result.status !== "refused" || !marks.some((mark) => mark.kind === "stop" && mark.started !== undefined)) return result;
  // An older server does not know that a stop can say which timer it is for.
  return send(connection, "marks", marks.map((mark) => {
    if (mark.kind !== "stop") return mark;
    const { started: _, ...plain } = mark;
    return plain;
  }));
}

async function send(connection: Connection, kind: "events" | "marks", items: readonly object[]): Promise<SendResult> {
  const reply = await request(connection, `v1/${kind}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ [kind]: items }),
  });
  if ("status" in reply) return reply;

  const { code, body } = reply;
  // Check the counts, so a login page or another service cannot pass for a saved upload.
  if (code === 200 && body?.added + body?.duplicates === items.length) return { status: "saved" };
  // "not_allowed" is an AI agent's token used for someone else's time. Waiting does not help, and would hold up the rest.
  if ((code === 400 && REFUSED.has(body?.error?.code)) || (code === 403 && body?.error?.code === "not_allowed")) {
    return { status: "refused", message: String(body.error.message) };
  }
  return { status: "unavailable", message: `Unexpected answer from the server (${code})` };
}

/** Checks the address and token without saving anything. */
export async function checkConnection(
  connection: Connection,
): Promise<Exclude<SendResult, { status: "saved" | "refused" }> | { status: "ok" }> {
  const reply = await request(connection, "v1/sessions?from=0&to=1", {});
  if ("status" in reply) return reply;
  if (reply.code === 200 && Array.isArray(reply.body?.sessions)) return { status: "ok" };
  return { status: "unavailable", message: `That address does not look like a Kavri server (${reply.code})` };
}

/** Whether what is sent to this address is encrypted on the way, or never leaves this computer. */
export function isPrivate(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname } = new URL(url);
  return protocol === "https:" || (protocol === "http:" && /^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname));
}

/** The address of a server as someone types it, or what is wrong with it. */
export function readServer(text: string): { url: string } | { problem: string } {
  const typed = text.trim();
  const address = /^[a-z][a-z\d+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`;
  if (!typed || !URL.canParse(address)) return { problem: "Enter the address of your server, such as https://kavri.example.com" };
  const { protocol, origin, pathname, username, password } = new URL(address);
  if (!/^https?:$/.test(protocol) || username || password) return { problem: "Enter the address of your server, such as https://kavri.example.com" };
  if (!isPrivate(address)) return { problem: "Use an address that starts with https://, so nobody on the way can read what is sent" };
  return { url: origin + pathname.replace(/\/+$/, "") };
}

/** A device waiting for its person to sign in and allow it. The secret is never shown or logged. */
export interface SignInRequest {
  secret: string;
  /** The person compares this with what the web app shows. */
  code: string;
  /** Opens the server's own sign-in, with whatever it asks for: a password, a code, or a passkey. */
  page: string;
  /** By this computer's clock. */
  until: number;
}

export async function askToSignIn(url: string, name: string): Promise<SignInRequest | { problem: string }> {
  if (!isPrivate(url)) return { problem: "Use an address that starts with https://" };
  const reply = await post(url, "v1/auth/requests", { name: name.slice(0, 100) });
  if ("status" in reply) return { problem: reply.status === "unauthorized" ? "Something in front of the server asks for a sign-in of its own" : reply.message };
  const { secret, code, expiresAt } = reply.body ?? {};
  if (reply.code === 200 && typeof secret === "string" && /^[A-Z]{4}-[A-Z]{4}$/.test(code) && typeof expiresAt === "number") {
    return { secret, code, page: `${url.replace(/\/+$/, "")}/#connect=${code}`, until: Date.now() + SIGN_IN_MS };
  }
  return { problem: reply.code === 404 ? "This server is too old for signing in, or is not a Kavri server. Update it first" : `Unexpected answer from the server (${reply.code})` };
}

/** Whether the person answered yet. A server that cannot be reached for a moment counts as waiting. */
export async function takeSignIn(url: string, { secret, until }: Pick<SignInRequest, "secret" | "until">): Promise<{ token: string } | { problem: string } | "waiting"> {
  if (Date.now() >= until) return { problem: "Nobody allowed it in time. Try again" };
  const reply = await post(url, "v1/auth/requests/token", { secret });
  if ("status" in reply) return reply.status === "unauthorized" ? { problem: "The request has ended. Try again" } : "waiting";
  const { status, token } = reply.body ?? {};
  if (status === "allowed" && typeof token === "string") return { token };
  return status === "refused" ? { problem: "It was refused in the web app" } : "waiting";
}

/** Asks every few seconds until there is an answer, or `stopped` says to give up. */
export async function waitForSignIn(url: string, request: SignInRequest, stopped: () => boolean = () => false, everyMs = 2_000): Promise<{ token: string } | { problem: string } | undefined> {
  while (!stopped()) {
    const answer = await takeSignIn(url, request);
    if (answer !== "waiting") return answer;
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
  return undefined;
}

const post = (url: string, path: string, body: object) =>
  request({ url }, path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export interface CurrentTimer {
  /** Undefined when no timer is running. */
  running?: Timer;
  /** The last timer that ended. */
  last?: Timer & { end: number };
}

export async function currentTimer(connection: Connection, actor: Actor): Promise<Failure | CurrentTimer> {
  const query = actor.type === "agent" ? `?${new URLSearchParams({ agent: actor.id })}` : "";
  const reply = await request(connection, `v1/timer${query}`, {});
  if ("status" in reply) return reply;
  if (reply.code === 200 && reply.body) return reply.body;
  return { status: "unavailable", message: `Unexpected answer from the server (${reply.code})` };
}

export async function loadReview(connection: Connection, from: number, to: number): Promise<Failure | Review> {
  const reply = await request(connection, `v1/review?from=${from}&to=${to}`, {});
  if ("status" in reply) return reply;
  if (reply.code === 200 && Array.isArray(reply.body?.drafts)) return reply.body;
  return { status: "unavailable", message: `Unexpected answer from the server (${reply.code})` };
}

/** Tasks a timer can be started for. None from a server too old to have them. */
export async function loadTasks(connection: Connection): Promise<Failure | TimerTask[]> {
  const reply = await request(connection, "v1/timer-tasks", {});
  if ("status" in reply) return reply;
  if (reply.code === 200 && Array.isArray(reply.body?.tasks)) return reply.body.tasks;
  if (reply.code === 404) return [];
  return { status: "unavailable", message: `Unexpected answer from the server (${reply.code})` };
}

/** What a token may do. */
export interface TokenRights {
  readDays: number;
  agent?: { id: string; forPerson: boolean; expiresAt: number };
}

export interface Worked {
  start: number;
  end?: number;
  label: string;
  branch?: string;
  project?: string;
  task?: { key: string; name: string };
  workType?: string;
  agent?: string;
  toAccept: boolean;
}

export interface Worklog {
  time: Worked[];
  running: Worked[];
  notes: { at: number; text: string; agent?: string }[];
  commits: { at: number; label: string; subject: string }[];
}

export async function tokenRights(connection: Connection): Promise<Failure | TokenRights> {
  const reply = await request(connection, "v1/device", {});
  if ("status" in reply) return reply;
  if (reply.code === 200 && typeof reply.body?.readDays === "number") return reply.body;
  return { status: "unavailable", message: reply.code === 404 ? "The server is too old for this. Update it first" : `Unexpected answer from the server (${reply.code})` };
}

export async function loadWorklog(connection: Connection, from: number, to: number): Promise<Failure | Worklog> {
  const reply = await request(connection, `v1/worklog?from=${from}&to=${to}`, {});
  if ("status" in reply) return reply;
  if (reply.code === 200 && Array.isArray(reply.body?.time)) return reply.body;
  return { status: "unavailable", message: String(reply.body?.error?.message ?? `Unexpected answer from the server (${reply.code})`) };
}

/** What a repo is called here, and the ID of its first commit. */
export interface RepoId {
  key: string;
  firstCommit: string;
}

/** Lets the server notice one repo under two names. Returns false if it is worth trying again later. */
export async function sendRepos(connection: Connection, repos: readonly RepoId[]): Promise<boolean> {
  // The server refuses the whole list over one name like these, such as a folder with an "@" in it.
  const named = repos.filter(({ key }) => !key.includes("@") && !key.includes("://") && key.trim() === key);
  if (named.length === 0) return true;
  const reply = await request(connection, "v1/repos", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ repos: named }),
  });
  // Any other answer is final, such as from a server too old to know about this.
  return !("status" in reply) && reply.code < 500;
}

export type Failure = Extract<SendResult, { status: "unauthorized" | "unavailable" }>;

async function request(
  { url, token, timeoutMs = TIMEOUT_MS, onClock, onRelease }: Omit<Connection, "token"> & { token?: string },
  path: string,
  init: RequestInit,
): Promise<Failure | { code: number; body: any }> {
  const asked = Date.now();
  try {
    const response = await fetch(new URL(path, url.endsWith("/") ? url : `${url}/`), {
      ...init,
      headers: { ...init.headers, ...(token !== undefined && { authorization: `Bearer ${token}` }) },
      // Never carry the token or activity to an address the user did not enter.
      redirect: "error",
      // In a browser, the token alone says who this is, not whoever is signed in there.
      credentials: "omit",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const serverTime = Date.parse(response.headers.get("date") ?? "");
    if (serverTime) onClock?.((asked + Date.now()) / 2 - serverTime);
    const release = response.headers.get("kavri-release");
    if (release) onRelease?.(release);
    if (response.status === 401) return { status: "unauthorized" };
    return { code: response.status, body: await response.json().catch(() => undefined) };
  } catch {
    // The original error can repeat request details, so it is not passed on.
    return { status: "unavailable", message: "Could not reach the server" };
  }
}
