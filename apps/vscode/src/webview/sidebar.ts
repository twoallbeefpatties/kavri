import { formatDuration, shortKey } from "@tymora/core";
import type { ToSidebar } from "../messages.js";
import { clock, contextFrom, nameOf, type Line, type View } from "../view.js";
import { get, onClick, send, setText } from "./dom.js";

const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const label = get<HTMLInputElement>("label");
const noteText = get<HTMLInputElement>("note-text");
let view: View | undefined;
let suggested = "";
let drawn = "";

addEventListener("message", ({ data }: MessageEvent<ToSidebar>) => {
  view = data.view;
  draw(view);
});

function draw(now: View) {
  const { mode, running, session, paused, problem, here } = now;
  const automatic = mode === "automatic";
  const focused = document.activeElement?.closest("section, form")?.id;

  get("automatic").setAttribute("aria-pressed", String(automatic));
  get("manual").setAttribute("aria-pressed", String(!automatic));

  get("problem").hidden = !problem;
  setText("problem-text", problem?.text ?? "");
  setText("problem-fix", problem?.fix.title ?? "");

  get("recording").hidden = !automatic || !!running;
  setText("recording-state", { on: "Recording", paused: "Recording paused", skipped: "This repo is skipped", nothing: "Open a folder to start recording" }[now.recording]);
  get("recording-mark").classList.toggle("off", now.recording !== "on");
  setText("pause", paused ? "Resume" : "Pause");
  const current = now.recording === "on" ? session : undefined;
  get("session").hidden = !current;
  if (current) {
    setText("session-time", formatDuration(current.length));
    setText("session-name", shortKey(current.context.key));
    setText("session-detail", [current.context.branch, `since ${time.format(current.start)}`].filter(Boolean).join(", "));
  }

  get("start").hidden = automatic || !!running;
  const suggestion = here ? shortKey(here.key) : "";
  // Follow the open repo until the person types a label of their own.
  if (label.value === suggested) label.value = suggestion;
  suggested = suggestion;
  drawBranch();

  get("running").hidden = !running;
  if (running) {
    setText("running-name", shortKey(running.context.key));
    setText("running-detail", [running.context.branch, `since ${time.format(running.start)}`].filter(Boolean).join(", "));
  }
  get("takes-over").hidden = !automatic || paused;

  setText("empty", now.total === undefined ? "Shown once the server answers." : now.lines.length || running ? "" : "Nothing yet.");
  get("empty").hidden = !get("empty").textContent;
  const lines = JSON.stringify(now.lines);
  if (lines !== drawn) get("lines").replaceChildren(...now.lines.map(drawLine));
  drawn = lines;
  setText("review", now.toReview ? `Review today (${now.toReview} waiting)` : "Review today");
  tick();

  // The button that was just pressed is gone, so keep the keyboard next to what replaced it.
  if (focused === "start" && running) get("stop").focus();
  if (focused === "running" && !running) (automatic ? get("start-other") : label).focus();
}

function drawBranch() {
  const chosen = contextFrom(label.value, view?.here);
  setText("branch", chosen?.branch ? `On branch ${chosen.branch}` : "");
}

function drawLine(line: Line): HTMLElement {
  const item = document.createElement("li");
  const mark = document.createElement("span");
  mark.className = `mark ${line.source}`;
  const words = document.createElement("div");
  const name = document.createElement("div");
  name.textContent = shortKey(line.context.key);
  name.title = nameOf(line.context);
  const detail = document.createElement("div");
  detail.className = "muted";
  detail.textContent = [time.format(line.start), line.context.branch, { activity: "", timer: "timer", accepted: "accepted" }[line.source]]
    .filter(Boolean)
    .join(", ");
  words.append(name, detail);
  const length = document.createElement("span");
  length.className = "length";
  length.textContent = formatDuration(line.length);
  const again = document.createElement("button");
  again.className = "again";
  again.title = `Start a timer for ${nameOf(line.context)}`;
  again.setAttribute("aria-label", again.title);
  again.addEventListener("click", () => send({ type: "start", context: line.context }));
  item.append(mark, words, length, again);
  return item;
}

/** Only the numbers that move. */
function tick() {
  if (!view) return;
  const { running, total, dayStart } = view;
  if (running) setText("clock", clock(Date.now() - running.start));
  const today = running ? Math.max(0, Date.now() - Math.max(running.start, dayStart)) : 0;
  setText("total", total === undefined ? "" : formatDuration(total + today));
}
setInterval(tick, 1000);

for (const mode of ["automatic", "manual"] as const) get(mode).addEventListener("click", () => send({ type: "mode", mode }));
label.addEventListener("input", drawBranch);
get("start").addEventListener("submit", (event) => {
  event.preventDefault();
  const context = contextFrom(label.value, view?.here);
  if (!context) return;
  send({ type: "start", context });
  label.value = suggested;
});
get("note").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = noteText.value.trim();
  if (!text) return;
  send({ type: "note", text });
  noteText.value = "";
  setText("note-saved", "Note added");
  setTimeout(() => setText("note-saved", ""), 4000);
});
get("problem-fix").addEventListener("click", () => {
  if (view?.problem) send({ type: "command", command: view.problem.fix.command });
});
get("pause").addEventListener("click", () => send({ type: "command", command: view?.paused ? "tymora.resume" : "tymora.pause" }));
onClick("start-other", "tymora.startTimer");
onClick("stop", "tymora.stopTimer");
onClick("review", "tymora.reviewToday");
send({ type: "ready" });
