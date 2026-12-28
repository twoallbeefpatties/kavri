import { contextForTask, formatDuration, shortKey, type TimerTask } from "@kavri/core";
import type { ToSidebar } from "../messages.js";
import { clock, contextFrom, nameOf, type GapChoice, type Line, type View } from "../view.js";
import { get, onClick, send, setText } from "./dom.js";

const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const label = get<HTMLInputElement>("label");
const task = get<HTMLSelectElement>("task");
const noteText = get<HTMLInputElement>("note-text");
let view: View | undefined;
let suggested = "";
let drawn = "";
let drawnTasks = "";

addEventListener("message", ({ data }: MessageEvent<ToSidebar>) => {
  view = data.view;
  draw(view);
});

function draw(now: View) {
  const { mode, running, session, paused, problem } = now;
  const automatic = mode === "automatic";
  const focused = document.activeElement?.closest("section, form")?.id;

  get("automatic").setAttribute("aria-pressed", String(automatic));
  get("manual").setAttribute("aria-pressed", String(!automatic));

  get("signing-in").hidden = !now.signingIn;
  setText("code", now.signingIn ?? "");
  get("problem").hidden = !problem || !!now.signingIn;
  setText("problem-text", problem?.text ?? "");
  setText("problem-fix", problem?.fix.title ?? "");
  get("update").hidden = !now.update;
  setText("update-text", now.update?.text ?? "");
  setText("update-show", now.update?.release ? "Install" : "Show");

  get("recording").hidden = !automatic || !!running;
  setText("recording-state", { on: "Recording", paused: now.pausedUntil ? `Paused until ${time.format(now.pausedUntil)}` : "Recording paused", skipped: "This repo is skipped", nothing: "Open a folder to start recording" }[now.recording]);
  get("recording-mark").classList.toggle("off", now.recording !== "on");
  get("breaks").hidden = now.seesBreaks || now.recording !== "on";
  setText("pause", paused ? "Resume" : "Pause");
  const current = now.recording === "on" ? session : undefined;
  get("session").hidden = !current;
  if (current) {
    setText("session-time", formatDuration(current.length));
    setText("session-name", shortKey(current.context.key));
    setText("session-detail", [current.context.branch, `since ${time.format(current.start)}`].filter(Boolean).join(", "));
  }

  get("start").hidden = automatic || !!running;
  drawTasks(now.tasks);
  suggestLabel();

  get("running").hidden = !running;
  if (running) {
    setText("running-name", shortKey(running.context.key));
    setText("running-task", running.task ? `${running.task.key} ${running.task.name}` : "");
    setText("running-detail", [running.context.branch, `since ${time.format(running.start)}`].filter(Boolean).join(", "));
  }
  get("takes-over").hidden = !automatic || paused;

  const { gap } = now;
  get("gap").hidden = !automatic || !gap;
  if (gap) {
    const range = `${time.format(gap.start)} to ${time.format(gap.end)}`;
    setText("gap-text", gap.away ? `Away ${range}. Was it work?` : `Nothing recorded ${range}. Was it work?`);
    get("gap-same").title = nameOf(gap.before.context);
  }

  setText("empty", now.total === undefined ? "Shown once the server answers." : now.lines.length || now.notes.length || running ? "" : "Nothing yet.");
  get("empty").hidden = !get("empty").textContent;
  const lines = JSON.stringify([now.lines, now.notes]);
  if (lines !== drawn) {
    const rows = [...now.lines.map((line) => ({ at: line.start, row: drawLine(line) })), ...now.notes.map((note) => ({ at: note.at, row: drawNote(note) }))];
    get("lines").replaceChildren(...rows.sort((a, b) => b.at - a.at).map(({ row }) => row));
  }
  drawn = lines;
  setText("review", now.toReview ? `Review today (${now.toReview} waiting)` : "Review today");
  tick();

  // The button that was just pressed is gone, so keep the keyboard next to what replaced it.
  if (focused === "start" && running) get("stop").focus();
  if (focused === "running" && !running) (automatic ? get("start-other") : label).focus();
}

function drawTasks(tasks: TimerTask[]) {
  const text = JSON.stringify(tasks);
  if (text === drawnTasks) return;
  drawnTasks = text;
  const chosen = task.value;
  task.replaceChildren(new Option("No task", ""), ...tasks.map(({ id, key, name }) => new Option(`${key} ${name}`, id)));
  // A task that was finished or removed elsewhere is no longer offered.
  task.value = tasks.some(({ id }) => id === chosen) ? chosen : "";
  task.hidden = get("task-label").hidden = tasks.length === 0;
}

/** What the timer is for if the person leaves the label alone. */
function workHere() {
  const chosen = view?.tasks.find(({ id }) => id === task.value);
  return chosen ? contextForTask(chosen, view?.here) : view?.here;
}

/** Follows the open repo and the chosen task until the person types a label of their own. */
function suggestLabel() {
  const here = workHere();
  const suggestion = here ? shortKey(here.key) : "";
  if (label.value === suggested) label.value = suggestion;
  suggested = suggestion;
  drawBranch();
}

function drawBranch() {
  const chosen = contextFrom(label.value, workHere());
  setText("branch", chosen?.branch ? `On branch ${chosen.branch}` : "");
}

function drawLine(line: Line): HTMLElement {
  const item = document.createElement("li");
  const mark = document.createElement("span");
  mark.className = `mark ${line.source}`;
  const words = document.createElement("div");
  const name = document.createElement("div");
  name.textContent = shortKey(line.context.key);
  name.title = [nameOf(line.context), line.task && `${line.task.key} ${line.task.name}`].filter(Boolean).join("\n");
  const detail = document.createElement("div");
  detail.className = "muted";
  detail.textContent = [time.format(line.start), line.task?.key ?? line.context.branch, { activity: "", timer: "timer", accepted: "" }[line.source]]
    .filter(Boolean)
    .join(", ");
  words.append(name, detail);
  const length = document.createElement("span");
  length.className = "length";
  length.textContent = formatDuration(line.length);
  const again = document.createElement("button");
  again.className = "again";
  again.title = `Start a timer for ${line.task ? `${line.task.key} ${line.task.name}` : nameOf(line.context)}`;
  again.setAttribute("aria-label", again.title);
  again.addEventListener("click", () => send({ type: "start", context: line.context, ...(line.task && { taskId: line.task.id }) }));
  item.append(mark, words, length, again);
  return item;
}

function drawNote({ at, text }: View["notes"][number]): HTMLElement {
  const item = document.createElement("li");
  item.className = "noted";
  item.title = text;
  const words = document.createElement("div");
  const said = document.createElement("div");
  said.textContent = text;
  const detail = document.createElement("div");
  detail.className = "muted";
  detail.textContent = `${time.format(at)}, note`;
  words.append(said, detail);
  item.append(words);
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
task.addEventListener("change", suggestLabel);
get("start").addEventListener("submit", (event) => {
  event.preventDefault();
  const context = contextFrom(label.value, workHere());
  if (!context) return;
  send({ type: "start", context, ...(task.value && { taskId: task.value }) });
  label.value = suggested;
  task.value = "";
  suggestLabel();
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
get("pause").addEventListener("click", () => send({ type: "command", command: view?.paused ? "kavri.resume" : "kavri.pause" }));
onClick("sign-in-page", "kavri.openSignInPage");
onClick("sign-in-cancel", "kavri.cancelSignIn");
onClick("start-other", "kavri.startTimer");
onClick("stop", "kavri.stopTimer");
onClick("review", "kavri.reviewToday");
get("update-show").addEventListener("click", () => send({ type: "command", command: view?.update?.release ? "kavri.update" : "kavri.showUpdate" }));
for (const choice of ["same", "call", "other", "leave"] satisfies GapChoice[]) {
  get(`gap-${choice}`).addEventListener("click", () => view?.gap && send({ type: "gap", start: view.gap.start, choice }));
}
send({ type: "ready" });
