import { shortKey } from "@kavri/core";
import type { ToSettings } from "../messages.js";
import { get, onClick, send, setText } from "./dom.js";

const modes = document.querySelectorAll<HTMLInputElement>("input[name=mode]");
const remind = get<HTMLSelectElement>("remindAfterMinutes");
const away = get<HTMLSelectElement>("whenAway");

addEventListener("message", ({ data: { settings, server } }: MessageEvent<ToSettings>) => {
  const automatic = settings.trackingMode === "automatic";
  for (const mode of modes) mode.checked = mode.value === settings.trackingMode;
  get("automatic-settings").hidden = !automatic;
  get("manual-settings").hidden = automatic;
  setText("skip-hint", settings.skipRepos.length ? settings.skipRepos.map(shortKey).join(", ") : "None. Work in every repo is recorded.");

  const minutes = String(settings.remindAfterMinutes);
  // Any number can be set in settings.json.
  if (![...remind.options].some((option) => option.value === minutes)) remind.add(new Option(`After ${minutes} minutes`, minutes));
  remind.value = minutes;
  away.value = settings.whenAway;
  get<HTMLInputElement>("fillLabel").checked = settings.fillLabel;
  get<HTMLInputElement>("showTime").checked = settings.showTime;
  get<HTMLInputElement>("recordCommits").checked = settings.recordCommits;

  setText("server", server.url);
  setText("server-state", server.state);
  get("disconnect").hidden = !server.connected;
  setText("connect", server.connected ? "Change server" : "Sign in");
});

for (const mode of modes) {
  mode.addEventListener("change", () => send({ type: "mode", mode: mode.value === "manual" ? "manual" : "automatic" }));
}
remind.addEventListener("change", () => send({ type: "set", key: "remindAfterMinutes", value: Number(remind.value) }));
away.addEventListener("change", () => send({ type: "set", key: "whenAway", value: away.value }));
for (const key of ["fillLabel", "showTime", "recordCommits"] as const) {
  const box = get<HTMLInputElement>(key);
  box.addEventListener("change", () => send({ type: "set", key, value: box.checked }));
}
onClick("skip", "kavri.chooseSkippedRepos");
onClick("connect", "kavri.connect");
onClick("disconnect", "kavri.disconnect");
onClick("log", "kavri.showLog");
send({ type: "ready" });
