import { loadReview, sendEvents, sendMarks, tokenRights, type Connection } from "@kavri/client/server";
import { defaultSessionOptions, newTrackerState, updateFor, uploadQueue, type NewEvent, type NewMark, type UploadResult } from "@kavri/core";
import { lastInput } from "./last-input.js";
import type { Answer, Ask, View } from "./messages.js";
import { labelOf, nameOf, type Site } from "./sites.js";
import { Storage, type Saved } from "./storage.js";
import { endWatch, newWatched, watch, type WatchOptions, type Watching } from "./watch.js";

const MINUTE = 60_000;
const HEARTBEAT = "heartbeat";
/** Set for as long as the browser runs. */
const OPENED = "opened";
/** The person's limits hardly ever change. */
const ASK_AGAIN_MS = 10 * MINUTE;

const storage = new Storage(chrome.storage.local);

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
    // Nothing is looked up before there is a site to record, or while recording is paused.
    if (sites.length === 0 || watched.tracker.paused) return;
    const label = labelOf(await addressInFront(), sites);
    const at = Date.now();
    const input = await lastInput((seconds) => chrome.idle.queryState(seconds), at, watched.tracker.lastInput);
    return added(saved, watch(watched, { at, label, input, first, minute }, optionsFor(saved)));
  });
}

let uploading: Promise<void> | undefined;
/** Only one at a time, or both would send the same records. */
const upload = () => (uploading ??= send().finally(() => (uploading = undefined)));

async function send() {
  const { server, askedAt } = await storage.read();
  if (!server) return;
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
      const { idleMinutes, awayMinutes, stops } = review;
      await storage.change(() => ({ idleMinutes, awayMinutes, takesStops: stops !== undefined, askedAt: now }));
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
    if (saved.server?.token !== server.token || saved.server.url !== server.url) return;
    return { problem: status === "done" ? undefined : status, ...(clockAhead !== undefined && { clockAhead }), ...(serverRelease !== undefined && { serverRelease }) };
  });
}

async function connect(url: string, token: string): Promise<string | undefined> {
  const connection = { url, token };
  const rights = await tokenRights(connection);
  if ("status" in rights) return rights.status === "unauthorized" ? "The server does not accept this token." : `${rights.message}.`;
  if (rights.agent) return "This token is for an AI agent, which cannot record your time. Add a device instead.";
  await storage.change(() => ({ server: connection, problem: undefined, askedAt: 0, serverRelease: undefined }));
  await upload();
  return undefined;
}

const same = (a: Site, b: Site) => nameOf(a).toLowerCase() === nameOf(b).toLowerCase();

async function answer(message: Ask): Promise<string | undefined> {
  switch (message.type) {
    case "connect":
      return connect(message.url, message.token);
    case "disconnect":
      await storage.change(() => ({ server: undefined, problem: undefined, askedAt: 0, serverRelease: undefined }));
      return undefined;
    case "add":
      await storage.change(({ sites }) => ({ sites: [...sites.filter((site) => !same(site, message.site)), message.site] }));
      return void (await look());
    case "remove":
      await look();
      await storage.change(({ sites, watched }) => {
        const left = sites.filter((site) => !same(site, message.site));
        // With no site left nothing is watched, so the time until the next one must not pass for being away.
        return { sites: left, ...(left.length === 0 && { watched: { ...newWatched, tracker: { ...newTrackerState, paused: watched.tracker.paused } } }) };
      });
      return void (await look());
    case "pause":
      // Time is exact up to the pause.
      await look();
      await storage.change((saved) => added(saved, endWatch(saved.watched, Date.now(), optionsFor(saved), true)));
      return void upload();
    case "resume":
      await storage.change(({ watched }) => ({ watched: { ...watched, tracker: { ...watched.tracker, paused: false } } }));
      return void (await look());
    case "view":
      return void (await look());
  }
}

async function view(): Promise<View> {
  const { server, sites, watched, events, marks, refused, problem, clockAhead, serverRelease } = await storage.read();
  const { version, version_name = version } = chrome.runtime.getManifest();
  const update = updateFor("the extension", version_name, serverRelease);
  return {
    ...(server && { server: server.url }),
    sites,
    paused: watched.tracker.paused,
    ...(watched.label !== undefined && { label: watched.label }),
    waiting: events.length + marks.length,
    refused,
    ...(problem && { problem }),
    clockAhead,
    ...(update && { update }),
  };
}

/** The button always says whether something is being recorded, and when it stopped working. */
async function show() {
  const { label, paused, problem, server, sites } = await view();
  const [badge, title] =
    problem === "unauthorized"
      ? ["!", "the server no longer accepts this browser"]
      : !server && sites.length > 0
        ? ["!", "not connected to a server"]
        : paused
          ? ["II", "paused"]
          : label !== undefined
            ? ["●", `recording ${label}`]
            : ["", "not recording this page"];
  await chrome.action.setBadgeBackgroundColor({ color: badge === "!" ? "#b42318" : "#0f766e" });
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
  if (change.url !== undefined) run(look);
});
chrome.windows.onFocusChanged.addListener(() => run(look));
chrome.permissions.onRemoved.addListener(() => run(look));
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name !== HEARTBEAT) return;
  run(async () => {
    await look(true);
    await show();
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

// The browser can drop alarms when it restarts, so this runs whenever the worker does.
void chrome.alarms.get(HEARTBEAT).then(async (alarm) => {
  if (!alarm) await chrome.alarms.create(HEARTBEAT, { periodInMinutes: 1 });
});
