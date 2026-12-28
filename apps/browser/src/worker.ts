import { askToSignIn, loadReview, loadTasks, sendEvents, sendMarks, waitForSignIn, type Connection, type SignInRequest } from "@kavri/client/server";
import {
  contextForTask,
  contextFrom,
  dayRange,
  dayView,
  defaultSessionOptions,
  lastGap,
  newTrackerState,
  taskName,
  updateFor,
  uploadQueue,
  type Gap,
  type NewEvent,
  type NewMark,
  type Review,
  type TimerTask,
  type Tracker,
  type UploadResult,
} from "@kavri/core";
import { hold, release, takeBack } from "./gaps.js";
import { lastInput } from "./last-input.js";
import type { Answer, Ask, View } from "./messages.js";
import { labelOf, nameOf, type Site } from "./sites.js";
import { Storage, type Saved } from "./storage.js";
import { groupLines } from "./today.js";
import { seal, unseal } from "./vault.js";
import { act, endWatch, isPaused, newWatched, watch, type WatchOptions, type Watching } from "./watch.js";

const MINUTE = 60_000;
const HEARTBEAT = "heartbeat";
/** Set for as long as the browser runs. */
const OPENED = "opened";
/** Someone is signing in. Its secret is only in memory, never on disk. */
const SIGN_IN = "signIn";
const SIGN_IN_PROBLEM = "signInProblem";
/** What the server last said about today, which is only kept while the browser runs. */
const TODAY = "today";
/** The person's limits hardly ever change. */
const ASK_AGAIN_MS = 10 * MINUTE;

const storage = new Storage(chrome.storage.local, { seal, unseal });
void storage.protect();

interface Day {
  day: { start: number; end: number };
  review: Review;
  tasks: TimerTask[];
}
type SigningIn = SignInRequest & { url: string };
interface Session {
  [SIGN_IN]?: SigningIn;
  [SIGN_IN_PROBLEM]?: string;
  [TODAY]?: Day;
}
const session = () => chrome.storage.session.get([SIGN_IN, SIGN_IN_PROBLEM, TODAY]) as Promise<Session>;

const optionsFor = ({ awayMinutes, takesStops, idleMinutes }: Saved): WatchOptions => ({
  newId: () => crypto.randomUUID(),
  timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  reportsAway: awayMinutes !== undefined,
  reportsStops: takesStops,
  idleMs: idleMinutes === undefined ? defaultSessionOptions.idleTimeoutMs : idleMinutes * MINUTE,
});

const added = (saved: Saved, { watched, events, marks }: Watching): Partial<Saved> => ({
  watched,
  ...(events.length > 0 && { events: [...saved.events, ...events] }),
  ...(marks.length > 0 && { marks: [...saved.marks, ...marks] }),
});

/** The address of the page in front. The browser only gives it on sites the person allowed. */
async function addressInFront(): Promise<string | undefined> {
  const window = await chrome.windows.getLastFocused({ populate: true }).catch(() => undefined);
  return window?.focused ? window.tabs?.find((tab) => tab.active)?.url : undefined;
}

/** Looks at what is in front, and records it if it is on a site the person chose. */
function look(minute = false) {
  return storage.change(async (saved) => {
    const first = !(await chrome.storage.session.get(OPENED))[OPENED];
    if (first) await chrome.storage.session.set({ [OPENED]: true });
    const { watched, sites } = saved;
    // Nothing is looked up before there is a site to record, or while recording is paused or off.
    if (sites.length === 0 || saved.manual || isPaused(watched, Date.now())) return;
    const label = labelOf(await addressInFront(), sites);
    const at = Date.now();
    const input = await lastInput((seconds) => chrome.idle.queryState(seconds), at, watched.tracker.lastInput);
    return added(saved, watch(watched, { at, label, input, first, minute }, optionsFor(saved)));
  });
}

let uploading: Promise<void> | undefined;
/** Only one at a time, or both would send the same records. */
const upload = () => (uploading ??= send().finally(() => (uploading = undefined)));

/** The token, readable. One that an older version left as it was is encrypted first. */
async function openServer(): Promise<{ url: string; token: string } | undefined> {
  const { server } = await storage.read();
  if (!server) return undefined;
  if (server.sealed) {
    const token = await unseal(server.sealed);
    // Without its key it is as good as refused, and signing in again sets both right.
    if (token === undefined) await storage.change(() => ({ problem: "unauthorized" }));
    return token === undefined ? undefined : { url: server.url, token };
  }
  const sealed = await seal(server.token);
  await storage.change((saved) => (saved.server?.token === server.token ? { server: { url: server.url, sealed } } : undefined));
  return server;
}

async function send() {
  await storage.change((saved) => release(saved, Date.now()));
  const server = await openServer();
  if (!server) return;
  const { askedAt } = await storage.read();
  let clockAhead: number | undefined;
  let serverRelease: string | undefined;
  const connection: Connection = { ...server, onClock: (ahead) => (clockAhead = ahead), onRelease: (release) => (serverRelease = release) };
  let status: UploadResult["status"] | undefined;
  // Ask first, since what the server understands decides which marks are made from here on. It also shows whether
  // the token is still good, even with nothing to send.
  const now = Date.now();
  if (now - askedAt >= ASK_AGAIN_MS) {
    const review = await loadReview(connection, now - 1, now);
    if ("status" in review) status = review.status;
    else {
      status = "done";
      await learn(review, server.url, now);
    }
  }
  if (status === undefined || status === "done") {
    const events = await uploadQueue(storage.queue("events"), (items) => sendEvents(connection, items as NewEvent[]));
    const marks = events.status === "done" ? await uploadQueue(storage.queue("marks"), (items) => sendMarks(connection, items as NewMark[])) : events;
    if (marks.status !== "done" || events.saved + marks.saved > 0) status = marks.status;
  }
  // Nothing was sent, so there is no news.
  if (status === undefined) return;
  await storage.change((saved) => {
    if (saved.server?.url !== server.url) return;
    return { problem: status === "done" ? undefined : status, ...(clockAhead !== undefined && { clockAhead }), ...(serverRelease !== undefined && { serverRelease }) };
  });
}

/** What the server says about this person, and the timer that runs, wherever it was started. */
function learn({ idleMinutes, awayMinutes, stops, running }: Review, url: string, askedAt: number) {
  return storage.change((saved) => {
    if (saved.server?.url !== url) return;
    const timer = running.find(({ actor }) => actor.type === "person");
    // A mark that waits here is not in the answer, so what this browser knows is newer.
    const watched = saved.marks.length > 0 ? saved.watched : act(saved.watched, Date.now(), optionsFor(saved), (tracker) => tracker.sync(timer)).watched;
    return { problem: undefined, idleMinutes, awayMinutes, takesStops: stops !== undefined, askedAt, watched };
  });
}

/** Today, for the popup. Only asked for while someone looks. */
async function refresh() {
  await upload();
  const server = await openServer();
  if (!server) return;
  const day = dayRange(new Date());
  const before = (await storage.read()).marks.length;
  const [review, found] = await Promise.all([loadReview(server, day.start, day.end), loadTasks(server)]);
  if ("status" in review) return void (await storage.change(() => ({ problem: review.status })));
  // Something done meanwhile is not in the answer.
  if ((await storage.read()).marks.length === before) await learn(review, server.url, Date.now());
  await chrome.storage.session.set({ [TODAY]: { day, review, tasks: "status" in found ? [] : found } satisfies Day });
}

/** The server's own page asks for the password, the code, or the passkey. This only waits for the answer. */
async function signIn(url: string): Promise<string | undefined> {
  const { os } = await chrome.runtime.getPlatformInfo();
  const browser = /Firefox|Edg|OPR|Vivaldi/.exec(navigator.userAgent)?.[0] ?? "Chrome";
  const systems: Record<string, string> = { mac: "macOS", win: "Windows", linux: "Linux", cros: "ChromeOS" };
  const request = await askToSignIn(url, `${{ Edg: "Edge", OPR: "Opera" }[browser] ?? browser}${systems[os] ? ` on ${systems[os]}` : ""}`);
  if ("problem" in request) return `${request.problem}.`;
  await chrome.storage.session.remove(SIGN_IN_PROBLEM);
  await chrome.storage.session.set({ [SIGN_IN]: { ...request, url } satisfies SigningIn });
  await chrome.tabs.create({ url: request.page });
  void waitForAnswer();
  return undefined;
}

let answering = false;
/** The browser can stop the worker meanwhile, so the heartbeat starts this again. */
async function waitForAnswer() {
  const request = (await session())[SIGN_IN];
  if (!request || answering) return;
  answering = true;
  let current = true;
  try {
    // Asking for something of the browser's keeps the worker awake.
    const look = setInterval(() => void session().then((now) => (current = now[SIGN_IN]?.secret === request.secret)), 1_000);
    const answer = await waitForSignIn(request.url, request, () => !current).finally(() => clearInterval(look));
    if (!answer || !current) return;
    if ("token" in answer) {
      const sealed = await seal(answer.token);
      await chrome.storage.session.remove(TODAY);
      await storage.change(({ server, watched }) => ({
        server: { url: request.url, sealed },
        problem: undefined,
        askedAt: 0,
        serverRelease: undefined,
        // A timer of another server means nothing to this one.
        ...(server && server.url !== request.url && { watched: { ...watched, tracker: { ...watched.tracker, running: undefined } } }),
      }));
    } else await chrome.storage.session.set({ [SIGN_IN_PROBLEM]: `${answer.problem}.` });
    await chrome.storage.session.remove(SIGN_IN);
    await refresh();
    await show();
  } finally {
    answering = false;
    // Someone started over while this one was waiting.
    if (!current) void waitForAnswer();
  }
}

const doWith = (work: (tracker: Tracker, saved: Saved) => void) =>
  storage.change((saved) => added(saved, act(saved.watched, Date.now(), optionsFor(saved), (tracker) => work(tracker, saved))));

/** The latest gap of today, unless the person already said what it was, or does not want to be asked. */
async function gapNow({ asksGaps, manual, watched }: Saved): Promise<Gap | undefined> {
  const today = (await session())[TODAY];
  return asksGaps && !manual && today && Date.now() < today.day.end ? lastGap(today.review, today.day, watched.tracker.settled ?? []) : undefined;
}

/** What came before a gap, by its task if it has one. */
async function nameOfWork({ before }: Gap): Promise<string> {
  const task = taskName((await session())[TODAY]?.tasks ?? [], before.taskId);
  return task ? `${task.key} ${task.name}` : before.context.key;
}

const MAX_LABEL = 500;
/** What to count, for a task, for the repo in front, or with a label of the person's own. */
function workOf(label: string, front: string | undefined, task: TimerTask | undefined) {
  const here = front === undefined ? undefined : { key: front };
  return contextFrom(label.slice(0, MAX_LABEL), task ? contextForTask(task, here) : here);
}

const same = (a: Site, b: Site) => nameOf(a).toLowerCase() === nameOf(b).toLowerCase();

async function answer(message: Ask): Promise<string | undefined> {
  switch (message.type) {
    case "signIn":
      return signIn(message.url);
    case "cancelSignIn":
      return void (await chrome.storage.session.remove([SIGN_IN, SIGN_IN_PROBLEM]));
    case "disconnect":
      await storage.change(({ watched }) => ({ server: undefined, problem: undefined, askedAt: 0, serverRelease: undefined, watched: { ...watched, tracker: { ...watched.tracker, running: undefined } } }));
      return void (await chrome.storage.session.remove(TODAY));
    case "add":
      await storage.change(({ sites }) => ({ sites: [...sites.filter((site) => !same(site, message.site)), message.site] }));
      return void (await look());
    case "remove":
      await look();
      await storage.change(({ sites, watched }) => {
        const left = sites.filter((site) => !same(site, message.site));
        // With no site left nothing is watched, so the time until the next one must not pass for being away.
        const { paused, pausedUntil, running, settled } = watched.tracker;
        return { sites: left, ...(left.length === 0 && { watched: { ...newWatched, tracker: { ...newTrackerState, paused, pausedUntil, running, settled } } }) };
      });
      return void (await look());
    case "pause":
      // Time is exact up to the pause.
      await look();
      await storage.change((saved) => added(saved, endWatch(saved.watched, Date.now(), optionsFor(saved), true, { minutes: message.minutes })));
      return void upload();
    case "resume":
      await storage.change(({ watched }) => ({ watched: { ...watched, tracker: { ...watched.tracker, paused: false, pausedUntil: undefined } } }));
      return void (await look());
    case "start": {
      const { watched } = await storage.read();
      const task = (await session())[TODAY]?.tasks.find(({ id }) => id === message.taskId);
      const context = workOf(message.label, watched.label, task);
      if (!context) return "Say what you are working on.";
      await doWith((tracker) => tracker.start(context, undefined, task?.id));
      return void (await refresh());
    }
    case "stop":
      await doWith((tracker) => tracker.running && tracker.stop());
      return void (await refresh());
    case "note": {
      const text = message.text.trim().slice(0, 2000);
      if (!text) return undefined;
      await doWith((tracker) => tracker.note(text));
      return void upload();
    }
    case "gap": {
      const other = contextFrom((message.label ?? "").slice(0, MAX_LABEL), undefined);
      if (message.choice === "other" && !other) return "Say what it was.";
      let found = false;
      await storage.change(async (saved) => {
        const gap = await gapNow(saved);
        // Another click was first.
        if (gap?.start !== message.start) return;
        found = true;
        const { start, end, before } = gap;
        const work = { same: before.context, call: { key: "Call" }, other, leave: undefined }[message.choice];
        const done = act(saved.watched, Date.now(), optionsFor(saved), (tracker) => {
          tracker.settle({ start, end });
          if (work) tracker.add(gap, work, message.choice === "same" ? before.taskId : undefined);
        });
        return hold(saved, done, { start, end }, message.choice === "same" ? await nameOfWork(gap) : work?.key, Date.now());
      });
      return found ? void upload() : "That gap was already answered.";
    }
    case "undoGap": {
      let undone = false;
      await storage.change((saved) => {
        const change = takeBack(saved, message.start);
        undone = change !== undefined;
        return change;
      });
      return undone ? undefined : "It was already saved. You can change it on the timesheet.";
    }
    case "switch":
      if (message.key === "manual" && message.on) {
        await look();
        await storage.change((saved) => ({ ...added(saved, endWatch(saved.watched, Date.now(), optionsFor(saved), false, { why: "manual" })), manual: true }));
        return void upload();
      }
      await storage.change(() => ({ [message.key]: message.on }));
      return void (await look());
    case "refresh":
      await look();
      return void (await refresh());
    case "view":
      return void (await look());
  }
}

async function view(): Promise<View> {
  const saved = await storage.read();
  const { server, sites, watched, events, marks, held, refused, problem, clockAhead, serverRelease, manual, asksGaps, suggestsTasks } = saved;
  const { version, version_name = version, update_url } = chrome.runtime.getManifest();
  const news = updateFor("the extension", version_name, serverRelease);
  // A copy from the store is updated by the browser, sometimes days later, once the store has reviewed it.
  const update = update_url !== undefined && news?.release ? undefined : news;
  const { [SIGN_IN]: signingIn, [SIGN_IN_PROBLEM]: signInProblem, [TODAY]: found } = await session();
  // Yesterday's answer says nothing about today.
  const today = found && Date.now() < found.day.end ? found : undefined;
  const day = today && dayView(today.review, today.day, Date.now(), today.tasks);
  const { running, pausedUntil } = watched.tracker;
  const gap = await gapNow(saved);
  const paused = isPaused(watched, Date.now());
  return {
    ...(server && { server: server.url }),
    ...(signingIn && { signingIn: { url: signingIn.url, code: signingIn.code, page: signingIn.page } }),
    ...(signInProblem && { signInProblem }),
    sites,
    manual,
    asksGaps,
    suggestsTasks,
    paused,
    ...(paused && pausedUntil !== undefined && { pausedUntil }),
    ...(watched.label !== undefined && !paused && { label: watched.label }),
    ...(day?.session && day.session.context.key === watched.label && { recordedFor: day.session.length }),
    ...(running && {
      running: { context: running.context, start: running.start, ...(((task) => task && { task })(taskName(today?.tasks ?? [], running.taskId))) },
    }),
    ...(day && { today: { groups: groupLines(day.lines), total: day.total ?? 0, dayStart: day.dayStart } }),
    tasks: today?.tasks ?? [],
    ...(gap && { gap: { start: gap.start, end: gap.end, away: gap.away, label: await nameOfWork(gap) } }),
    ...(held && Date.now() < held.until && { undo: { ...held.gap, ...(held.label !== undefined && { label: held.label }), until: held.until } }),
    waiting: events.length + marks.length + (held?.marks.length ?? 0),
    refused,
    ...(problem && { problem }),
    clockAhead,
    ...(update && { update }),
  };
}

/** The button always says whether something is being recorded, and when it stopped working. */
async function show() {
  const { label, paused, problem, server, sites, running } = await view();
  const minutes = running && Math.max(0, Math.floor((Date.now() - running.start) / MINUTE));
  const [badge, title] =
    problem === "unauthorized"
      ? ["!", "sign in again"]
      : !server && (sites.length > 0 || running)
        ? ["!", "not connected to a server"]
        : running && minutes !== undefined
          ? [minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`, `a timer runs for ${running.context.key}`]
        : paused
          ? ["II", "paused"]
          : label !== undefined
            ? ["●", `recording ${label}`]
            : ["", "not recording this page"];
  await chrome.action.setBadgeBackgroundColor({ color: badge === "!" ? "#b42318" : "#187060" });
  await chrome.action.setBadgeTextColor({ color: "#ffffff" });
  await chrome.action.setBadgeText({ text: badge });
  await chrome.action.setTitle({ title: `Kavri: ${title}` });
}

/** Errors are only written down here, without any address. */
const run = (work: () => Promise<unknown>) =>
  void work()
    .then(show)
    .catch((error: unknown) => console.error("Kavri:", error instanceof Error ? error.message : "failed"));

chrome.tabs.onActivated.addListener(() => run(look));
chrome.tabs.onUpdated.addListener((_, change) => {
  // The browser does not give the address of a site that was not added, so leaving for one only shows as loading.
  if (change.url !== undefined || change.status === "loading") run(look);
});
chrome.windows.onFocusChanged.addListener(() => run(look));
chrome.permissions.onRemoved.addListener(() => run(look));
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name !== HEARTBEAT) return;
  run(async () => {
    await look(true);
    await show();
    void waitForAnswer();
    await upload();
  });
});
chrome.runtime.onStartup.addListener(() => run(look));
chrome.runtime.onInstalled.addListener(() => run(look));

chrome.runtime.onMessage.addListener((message: Ask, _, reply: (answer: Answer) => void) => {
  void (async () => {
    const error = await answer(message).catch(() => "Something went wrong. Try again.");
    reply({ view: await view(), ...(error !== undefined && { error }) });
    await show();
  })();
  // Keeps the channel open for the answer.
  return true;
});

/** Shortcuts, which the person can change in the browser. */
chrome.commands.onCommand.addListener((command) =>
  run(async () => {
    const { watched } = await storage.read();
    if (command === "toggle-pause") await answer({ type: isPaused(watched, Date.now()) ? "resume" : "pause" });
    if (command !== "toggle-timer") return;
    if (watched.tracker.running) await answer({ type: "stop" });
    else if (watched.label !== undefined) await answer({ type: "start", label: watched.label });
    // Nothing says what the timer would be for.
    else await chrome.action.openPopup();
  }),
);

// The browser can drop alarms when it restarts, so this runs whenever the worker does.
void chrome.alarms.get(HEARTBEAT).then(async (alarm) => {
  if (!alarm) await chrome.alarms.create(HEARTBEAT, { periodInMinutes: 1 });
});
