import { askToSignIn, checkConnection, currentTimer, DiskQueue, firstCommit, loadTasks, readServer, sendMarks, sendRepos, waitForSignIn, type Connection, type CurrentTimer } from "@kavri/client";
import {
  buildTimers,
  contextForTask,
  openTasks,
  sameActor,
  updateFor,
  uploadQueue,
  type Actor,
  type NewMark,
  type Timer,
  type TimerTask,
  type WorkContext,
} from "@kavri/core";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { configFolder, DEFAULT_URL, oldTokenFor, queueFolder, queueKeys, readConnection, saveConnection, savedTasks, saveTasks, usesKeychain, works, type Env } from "./config.js";
import { gitContext } from "./git.js";
import { KeychainError, type Keychain } from "./keychain.js";
import { createMcp } from "./mcp.js";
import about from "../package.json" with { type: "json" };

/** 0.0.1 in the repo. A release has its own, which scripts/set-release.mjs puts there. */
const { version } = about;

export const usage = `Usage:
  kavri connect [url]      Connect to your server, by signing in in your browser
  kavri start [label]      Start a timer, and stop the last one
  kavri stop               Stop the timer
  kavri status             Show the timer
  kavri note <text>        Add a note to your day
  kavri tasks              List tasks that are not done, the likeliest first
  kavri mcp                Let an AI agent use Kavri, over standard input and output

Without a label, start uses the git repo and branch you are in.

Options:
  --task <key>      Start the timer for a task, such as BOOK-12
  --branch <name>   Branch to go with a label
  --agent <name>    Track an agent's time instead of yours
  --no-keychain     With connect, keep the token in a private file instead. It is not encrypted
  --with-token      With connect, read a device token from standard input instead of signing in
  --json            Print one JSON object. Times are UTC milliseconds
  --version         Show the version
  --help            Show this help

Settings (environment variables, used before saved ones):
  KAVRI_URL     Server address  (default ${DEFAULT_URL})
  KAVRI_TOKEN   Device token
  KAVRI_HOME    Folder for the saved settings and records waiting to upload

If the server cannot be reached, records are saved here and sent by the next start, stop, note, or status.`;

export interface Io {
  env: Env;
  cwd: string;
  out: (text: string) => void;
  err: (text: string) => void;
  /** Reads the token without showing it. */
  readToken: (prompt: string) => Promise<string>;
  now?: () => number;
  /** Shows a page in the person's browser, if there is one. */
  open?: (page: string) => void;
  /** Where to keep the token. */
  keychain?: Keychain | undefined;
  /** Standard input, line by line. */
  lines?: () => AsyncIterable<string>;
  /** Another version than the built one, for tests. */
  version?: string;
}

class UsageError extends Error {}

/** Returns the exit code: 0 done or saved, 1 failed, 2 used wrongly. */
export async function run(args: string[], io: Io): Promise<number> {
  const json = args.includes("--json");
  try {
    return await dispatch(args, io);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Something went wrong";
    const wrong = error instanceof UsageError;
    if (json) io.out(JSON.stringify({ error: { code: wrong ? "usage" : "failed", message } }));
    else io.err(`${message.split("\n").map(clean).join("\n")}${wrong ? "\nRun kavri --help to see how it works." : ""}`);
    return wrong ? 2 : 1;
  }
}

async function dispatch(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parse(args);
  const [command, ...words] = positionals;
  if (values.help) {
    io.out(usage);
    return 0;
  }
  if (values.version) {
    io.out(values.json ? JSON.stringify({ version }) : version);
    return 0;
  }
  const text = words.join(" ").trim();
  if (values.branch !== undefined && (command !== "start" || !text)) {
    throw new UsageError("--branch goes with a label: kavri start <label> --branch <name>");
  }
  if (values.task !== undefined && command !== "start") throw new UsageError("--task goes with start: kavri start --task <key>");
  for (const option of ["no-keychain", "with-token"] as const) {
    if (values[option] && command !== "connect") throw new UsageError(`--${option} goes with connect`);
  }
  const actor: Actor = values.agent === undefined ? { type: "person" } : { type: "agent", id: limit(values.agent, 200, "--agent") };
  const say = (data: object, lines: string[]) =>
    io.out(values.json ? JSON.stringify(data) : lines.map(clean).join("\n"));

  switch (command) {
    case "connect":
      return connect(text, io, say, { withToken: values["with-token"] === true, inFile: values["no-keychain"] === true });
    case "start": {
      const task = values.task === undefined ? undefined : await findTask(io, limit(values.task, 100, "--task"));
      const here = text ? undefined : await gitContext(io.cwd);
      const context = text
        ? {
            key: limit(text, 500, "The label"),
            ...(values.branch === undefined ? {} : { branch: limit(values.branch, 500, "--branch") }),
          }
        : task
          ? contextForTask(task, here)
          : needRepo(here);
      const code = await record(io, say, actor, { kind: "start", context, ...(task && { taskId: task.id }) });
      if (context === here) await tellRepo(io, context);
      return code;
    }
    case "note":
      return record(io, say, actor, { kind: "note", text: limit(text, 2000, "The note") });
    case "tasks":
      if (text) throw new UsageError("kavri tasks takes no other words");
      return listTasks(io, say);
    case "mcp":
      if (text) throw new UsageError("kavri mcp takes no other words");
      return serveMcp(io);
    case "stop":
    case "status":
      if (text) throw new UsageError(`kavri ${command} takes no other words`);
      return command === "stop" ? record(io, say, actor, { kind: "stop" }) : status(io, say, actor);
    case undefined:
      throw new UsageError(usage);
    default:
      throw new UsageError(`There is no command called "${command}"`);
  }
}

/**
 * Its token comes only from the environment. The saved one is the person's own, and an agent should not have it.
 * Nothing waits on this computer: an agent is told that saving failed, and can try again.
 */
async function serveMcp(io: Io): Promise<number> {
  if (!io.env.KAVRI_TOKEN) throw new UsageError("Set KAVRI_TOKEN to an AI agent's token. Add the agent under Devices in the web app.");
  const connection = (await readConnection(io.env))!;
  const answer = createMcp({ connection, cwd: io.cwd, ...(io.now && { now: io.now }) });
  for await (const line of io.lines?.() ?? []) {
    if (!line.trim()) continue;
    const reply = await answer(line);
    if (reply !== undefined) io.out(reply);
  }
  return 0;
}

const CHECK_CLOCK = "Check that this computer's clock is right.";

type Say = (data: object, lines: string[]) => void;
type MarkBody = { kind: "start"; context: WorkContext; taskId?: string } | { kind: "stop"; started?: number } | { kind: "note"; text: string };

/** Saves the mark on this computer first, so nothing after that can lose it. */
async function record(io: Io, say: Say, actor: Actor, body: MarkBody): Promise<number> {
  const at = (io.now ?? Date.now)();
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const queue = await openQueue(io.env);
  // A timer whose start still waits here is the one that is meant, whatever was started elsewhere since.
  const started = body.kind === "stop" ? fromMarks(await readable(io, queue), actor).running?.start : undefined;
  const mark: NewMark = { id: randomUUID(), at, timeZone, actor, ...body, ...(started !== undefined && { started }) } as NewMark;
  await queue.add(mark);

  const { timers, tasks, waiting, refused, problem } = await sync(io, queue, actor);
  const uploaded = !problem && refused === 0;
  const shared = { uploaded, waiting, ...(refused > 0 && { refused }), ...(problem ? { problem } : {}) };
  const lines: string[] = [];
  let code = 0;

  if (refused > 0) {
    code = 1;
    lines.push(`The server refused ${refused} record(s). They are kept in ${join(await queueFolder(io.env), "refused")}`);
  }

  if (body.kind === "note") {
    if (refused === 0) lines.push("Noted");
    say({ note: { at, text: body.text }, ...shared }, [...lines, ...saved(problem)]);
    return code;
  }

  const stopped = timers.last?.end === at ? timers.last : undefined;
  if (stopped) lines.push(`Stopped ${name(stopped, tasks)} after ${duration(stopped.end - stopped.start)}`);
  if (body.kind === "stop") {
    if (!stopped && !problem && timers.running) {
      code = 1;
      lines.push(`The server is not using this stop. ${CHECK_CLOCK}`);
    } else if (!stopped) lines.push(uploaded ? "No timer was running" : problem ? "Stop saved" : "The stop was not saved");
    say({ stopped: stopped ? describe(stopped, tasks) : null, ...shared }, [...lines, ...saved(problem)]);
    return code;
  }

  const running = timers.running;
  if (running?.start === at) lines.push(`Started ${name(running, tasks)}`);
  else if (problem) lines.push("Start saved");
  else {
    code = 1;
    lines.push(`The server is not using this start. ${CHECK_CLOCK}`);
  }
  say({ timer: running ? describe(running, tasks) : null, stopped: stopped ? describe(stopped, tasks) : null, ...shared }, [
    ...lines,
    ...saved(problem),
  ]);
  return code;
}

/** What waits here and can be read now. A keychain that did not give one key is not asked for more. */
async function readable(io: Io, queue: DiskQueue<NewMark>): Promise<NewMark[]> {
  if (io.keychain) {
    const keys = queueKeys(io.env, io.keychain);
    let locked = false;
    queue.useKeys({
      ...keys,
      read: async (id) => {
        const key = locked ? undefined : await keys.read(id);
        locked = key === undefined;
        return key;
      },
    });
  }
  return queue.peek(Infinity).catch(() => []);
}

async function status(io: Io, say: Say, actor: Actor): Promise<number> {
  const { timers, tasks, waiting, refused, problem, update } = await sync(io, await openQueue(io.env), actor);
  const now = (io.now ?? Date.now)();
  const { running } = timers;
  const lines = running
    ? [`${name(running, tasks)}, ${duration(now - running.start)} since ${clock(running.start, now)}`]
    : [problem === "locked" ? "Cannot tell whether a timer is running" : problem ? "No timer started here is waiting to upload" : "No timer is running"];
  if (refused > 0) lines.push(`The server refused ${refused} record(s). They are kept in ${join(await queueFolder(io.env), "refused")}`);
  if (problem) lines.push(`${explain(problem)} ${waiting} waiting to upload.`);
  const old = io.keychain && (await oldTokenFor(io.env));
  if (old) lines.push(`Your token is in a plain file. To move it to the keychain, run kavri connect ${old}`);
  if (update) lines.push(`${update.text} See ${update.url}`);
  say({ timer: running ? describe(running, tasks, now) : null, online: !problem, waiting, ...(refused > 0 && { refused }), ...(problem ? { problem } : {}), ...(update && { update }) }, lines);
  return problem || refused > 0 ? 1 : 0;
}

type Problem = "not_connected" | "locked" | "unauthorized" | "unavailable";

/** Uploads what is waiting, then asks for the timer. Offline, works the timer out from what is waiting. */
async function sync(io: Io, queue: DiskQueue<NewMark>, actor: Actor) {
  let problem: Problem | undefined;
  const saved = await readConnection(io.env, io.keychain).catch((error: unknown) => {
    // The record is saved by now, and waits like it does when the server is away.
    if (!(error instanceof KeychainError)) throw error;
    problem = "locked";
    return undefined;
  });
  // A locked one would be asked again for each record that waits.
  if (io.keychain && problem !== "locked") {
    const keys = queueKeys(io.env, io.keychain);
    queue.useKeys(keys);
    // Only once the keychain gave the token, since it can be locked. If it fails now, nothing changes.
    if (saved && (await usesKeychain(io.env))) await queue.protect(keys).catch(() => {});
  }
  let release: string | undefined;
  const connection = saved && { ...saved, onRelease: (server: string) => (release = server) };
  let timers: CurrentTimer | undefined;
  let refused = 0;

  if (!connection) problem ??= "not_connected";
  else {
    const upload = await uploadQueue(queue, (marks) => sendMarks(connection, marks));
    refused = upload.refused;
    if (upload.status !== "done") problem = upload.status;
    else {
      const reply = await currentTimer(connection, actor);
      if ("status" in reply) problem = reply.status;
      else timers = reply;
    }
  }

  const waiting = await queue.peek(Infinity);
  const { locked } = await queue.counts();
  timers ??= fromMarks(waiting, actor);
  let tasks = await savedTasks(io.env, connection?.url);
  const named = [timers.running?.taskId, timers.last?.taskId].filter((id) => id !== undefined);
  // Ask only when a timer has a task that is new to this computer.
  if (connection && !problem && named.some((id) => !tasks.some((task) => task.id === id))) {
    tasks = (await freshTasks(io, connection)) ?? tasks;
  }
  const update = updateFor("the kavri command", io.version ?? version, release);
  return { timers, tasks, waiting: waiting.length + locked, refused, problem, update };
}

async function freshTasks(io: Io, connection: Connection): Promise<TimerTask[] | undefined> {
  const tasks = await loadTasks(connection);
  if ("status" in tasks) return undefined;
  await saveTasks(io.env, connection.url, tasks);
  return tasks;
}

/** The server's tasks, or the ones last seen if it cannot be reached. */
async function knownTasks(io: Io): Promise<{ tasks: TimerTask[]; online: boolean }> {
  const connection = await readConnection(io.env, io.keychain);
  if (!connection) throw new Error(explain("not_connected"));
  const fresh = await freshTasks(io, connection);
  return { tasks: fresh ?? (await savedTasks(io.env, connection.url)), online: fresh !== undefined };
}

async function findTask(io: Io, key: string): Promise<TimerTask> {
  const { tasks, online } = await knownTasks(io);
  const task = tasks.find((task) => task.key.toLowerCase() === key.toLowerCase());
  if (task) return task;
  throw new Error(
    online
      ? `There is no task called ${key}. Run kavri tasks to see them.`
      : `Could not get tasks from the server, and ${key} is not one this computer has seen. Start without --task, and link it in the web app.`,
  );
}

const COLUMNS = { todo: "to do", doing: "in progress", review: "in review", done: "done" };

async function listTasks(io: Io, say: Say): Promise<number> {
  const known = await knownTasks(io);
  const tasks = openTasks(known.tasks, await gitContext(io.cwd));
  const width = Math.max(0, ...tasks.map((task) => task.key.length));
  const lines = tasks.map(
    ({ key, name, projectName, column, mine }) =>
      `${key.padEnd(width)}  ${name}  (${[projectName, COLUMNS[column], ...(mine ? ["yours"] : [])].join(", ")})`,
  );
  if (!tasks.length) lines.push("No open tasks. Add them in the web app.");
  if (!known.online) lines.push("Could not get tasks from the server, so these are the ones last seen.");
  say({ tasks: tasks.map(({ key, name, projectName, column, mine }) => ({ key, name, project: projectName, column, mine })), online: known.online }, lines);
  return known.online ? 0 : 1;
}

function fromMarks(marks: NewMark[], actor: Actor): CurrentTimer {
  const mine = buildTimers(marks).filter((timer) => sameActor(timer.actor, actor));
  const running = mine.find((timer) => timer.end === undefined);
  const last = mine.filter((timer): timer is Timer & { end: number } => timer.end !== undefined).at(-1);
  return { ...(running && { running }), ...(last && { last }) };
}

async function connect(address: string, io: Io, say: Say, { withToken, inFile }: { withToken: boolean; inFile: boolean }): Promise<number> {
  const server = readServer(address || io.env.KAVRI_URL || DEFAULT_URL);
  if ("problem" in server) throw new UsageError(`${server.problem}.`);
  const { url } = server;
  // Found out first, so nobody signs in for a token that then has nowhere to go.
  if (!inFile && !(io.keychain && (await works(io.keychain, configFolder(io.env))))) {
    throw new Error("This computer has no keychain that works, so the token could not be kept encrypted. To keep it in a file that only you can read, add --no-keychain. For a script, set KAVRI_TOKEN instead.");
  }
  const token = withToken ? (await io.readToken(`Device token for ${clean(url)}: `)).trim() : await signIn(url, io);
  if (!token) throw new UsageError("No token given");

  const check = await checkConnection({ url, token, timeoutMs: 5_000 });
  if (check.status === "unauthorized") throw new Error(`${url} did not accept that token. It may be mistyped or revoked.`);
  await saveConnection(io.env, { url, token }, inFile ? undefined : io.keychain);
  const queue = await openQueue(io.env);
  // `sync` tries again if this does not work.
  if (inFile) await queue.unprotect();
  else if (io.keychain && !io.env.KAVRI_TOKEN) await queue.protect(queueKeys(io.env, io.keychain)).catch(() => {});
  const connected = check.status === "ok";
  say({ connected, url, keychain: !inFile }, [
    connected ? `Connected to ${url}` : `Token saved, but not checked. ${check.message}.`,
    inFile ? `The token is in ${configFolder(io.env)}, in a file for your user only. It is not encrypted.` : "The token is in this computer's keychain.",
  ]);
  return 0;
}

/** The person signs in on the server's own page, on this computer or any other. */
async function signIn(url: string, io: Io): Promise<string> {
  const request = await askToSignIn(url, `${hostname()}, command line`);
  if ("problem" in request) throw new Error(`${request.problem}.`);
  io.err(`To connect, sign in at:\n\n  ${request.page}\n\nCheck that it shows this code: ${request.code}\nWaiting…`);
  io.open?.(request.page);
  const answer = await waitForSignIn(url, request);
  if (!answer || "problem" in answer) throw new Error(`${answer?.problem ?? "Stopped"}.`);
  return answer.token;
}

/** Lets the server notice this repo under another name. Only a hint, so nothing is said if it fails. */
async function tellRepo(io: Io, { key }: WorkContext) {
  const connection = await readConnection(io.env, io.keychain).catch(() => undefined);
  const id = connection && (await firstCommit("git", io.cwd, 2_000));
  if (id) await sendRepos({ ...connection, timeoutMs: 2_000 }, [{ key, firstCommit: id }]);
}

function needRepo(context: WorkContext | undefined): WorkContext {
  if (!context) throw new UsageError('This folder is not in a git repo. Give a label: kavri start "Client call"');
  return context;
}

async function openQueue(env: Env) {
  const queue = new DiskQueue<NewMark>(await queueFolder(env), { plain: Boolean(env.KAVRI_TOKEN) });
  await queue.open();
  return queue;
}

function parse(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        branch: { type: "string" },
        task: { type: "string" },
        agent: { type: "string" },
        json: { type: "boolean" },
        "no-keychain": { type: "boolean" },
        "with-token": { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean" },
      },
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : "Unknown option");
  }
}

function limit(value: string, max: number, what: string): string {
  const text = value.trim();
  if (!text) throw new UsageError(`${what} is empty`);
  if (text.length > max) throw new UsageError(`${what} can be ${max} characters at most`);
  return text;
}

function saved(problem: Problem | undefined): string[] {
  return problem ? [`${explain(problem)} Saved here, and sent by the next command that gets through.`] : [];
}

function explain(problem: Problem): string {
  if (problem === "not_connected") return "Not connected to a server yet. Run kavri connect.";
  if (problem === "locked") return new KeychainError().message;
  if (problem === "unauthorized") return "The server did not accept the device token. Run kavri connect.";
  return "Could not reach the server.";
}

function describe(timer: Timer, tasks: readonly TimerTask[], now?: number) {
  const task = tasks.find(({ id }) => id === timer.taskId);
  const { context, actor, start, end, timeZone } = timer;
  const until = end ?? now;
  return {
    label: context.key,
    ...(context.branch === undefined ? {} : { branch: context.branch }),
    ...(task && { task: { key: task.key, name: task.name } }),
    actor,
    start,
    ...(end === undefined ? {} : { end }),
    ...(until === undefined ? {} : { durationMs: until - start }),
    timeZone,
  };
}

function name({ context: { key, branch }, taskId }: Timer, tasks: readonly TimerTask[]): string {
  const label = branch === undefined ? key : `${key} (${branch})`;
  const task = taskId === undefined ? undefined : tasks.find(({ id }) => id === taskId);
  return task ? `${label} for ${task.key} ${task.name}` : label;
}

function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function clock(at: number, now: number): string {
  const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
  return new Intl.DateTimeFormat(undefined, {
    ...(sameDay ? {} : { weekday: "short", month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
}

/** Labels can come from other devices and agents. Control characters could drive the terminal. */
function clean(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
}
