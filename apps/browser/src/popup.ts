import { get, say } from "./dom.js";
import { ask, type View } from "./messages.js";
import { labelOf, suggestSite } from "./sites.js";

const CLOCK_WARNING_MS = 2 * 60_000;

// Clicking the button lets Kavri see this one address, until the tab goes elsewhere. It is only used here.
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const suggestion = tab?.url === undefined ? undefined : suggestSite(tab.url);

function problemOf({ server, problem, clockAhead, refused, waiting }: View): string | undefined {
  if (!server) return "Not connected to a server yet. Open Settings to connect.";
  if (problem === "unauthorized") return "The server no longer accepts this browser. Connect again in Settings.";
  if (problem === "unavailable") return `The server cannot be reached. ${waiting} waiting to be sent.`;
  if (Math.abs(clockAhead) > CLOCK_WARNING_MS) return "This computer's clock is wrong, so time is recorded at the wrong moment.";
  return refused > 0 ? `The server refused ${refused} records.` : undefined;
}

function show(view: View) {
  const { paused, label, sites, server } = view;
  const chosen = labelOf(tab?.url, sites) !== undefined;
  say("state", paused ? "Paused" : label !== undefined ? `Recording ${label}` : "Not recording this page");
  say("detail", paused || label !== undefined || sites.length === 0 ? undefined : chosen ? "It starts once you use the page." : "It is not on a site you chose.");
  say("problem", problemOf(view));
  const { update } = view;
  say("update", update?.text);
  get("show-update").hidden = !update;
  get("show-update").onclick = () => void chrome.tabs.create({ url: update!.url }).then(() => window.close());
  get("add").hidden = chosen || suggestion === undefined;
  get("pause").hidden = sites.length === 0;
  get("pause").textContent = paused ? "Resume" : "Pause";
  get("pause").onclick = async () => show((await ask({ type: paused ? "resume" : "pause" })).view);
  get("open").hidden = !server;
  get("open").onclick = () => void chrome.tabs.create({ url: server! }).then(() => window.close());
}

get("settings").onclick = () => void chrome.runtime.openOptionsPage().then(() => window.close());
// The browser closes this popup when it asks for access, so sites are added on the settings page.
get("add").onclick = () => void chrome.tabs.create({ url: `options.html#${encodeURIComponent(suggestion!)}` }).then(() => window.close());
show((await ask({ type: "view" })).view);
