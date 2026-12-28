import { clock, formatDuration, openTasks, shortKey } from "@kavri/core";
import { get, say } from "./dom.js";
import { ask, type Answer, type Ask, type View } from "./messages.js";
import { labelOf, suggestSite, suggestTask } from "./sites.js";

const CLOCK_WARNING_MS = 2 * 60_000;
const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const MOST_LINES = 3;

// Clicking the button lets Kavri see this one page, until the tab goes elsewhere. It is only used here, and never sent.
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const suggestion = tab?.url === undefined ? undefined : suggestSite(tab.url);
const work = get<HTMLInputElement>("work");
const task = get<HTMLSelectElement>("task");
let view: View;
let choosing = false;

function problemOf({ problem, clockAhead, refused, waiting }: View): string | undefined {
  if (problem === "unauthorized") return "The server no longer accepts this browser. Sign in again.";
  if (problem === "unavailable") return `The server cannot be reached. ${waiting === 1 ? "1 record waits" : `${waiting} records wait`} here and will be sent once it is back.`;
  if (Math.abs(clockAhead) > CLOCK_WARNING_MS) return "This computer's clock is wrong, so time is recorded at the wrong moment.";
  return refused > 0 ? `The server refused ${refused} records.` : undefined;
}

function draw(next: View) {
  view = next;
  const { paused, pausedUntil, label, recordedFor, sites, server, manual, running, gap, today, update, problem } = view;
  const connected = server !== undefined && problem !== "unauthorized";
  const chosen = labelOf(tab?.url, sites) !== undefined;
  const recording = label !== undefined && !manual;
  say("problem", server ? problemOf(view) : undefined);

  get("setup").hidden = connected;
  say("setup-text", view.signingIn ? "Finish signing in, in the tab that opened." : "Your time goes only there. Nothing is recorded until you add a site.");
  get("connect").textContent = view.signingIn ? "Show" : problem === "unauthorized" ? "Sign in again" : "Connect";

  get("running").hidden = !running;
  get("timer").hidden = !connected || !choosing || !!running;
  get("now").hidden = !connected || choosing || !!running;
  say("state", paused ? `Paused${pausedUntil ? ` until ${time.format(pausedUntil)}` : ""}` : recording ? "Recording" : manual ? "Timers only" : "Not recording this page");
  get("state").className = paused ? "waiting" : recording ? "ink dot" : "muted";
  say("label", paused || manual ? undefined : recording ? shortKey(label) : chosen ? undefined : suggestion);
  say("recorded", recording && !paused && recordedFor !== undefined ? formatDuration(recordedFor) : undefined);
  say(
    "detail",
    paused
      ? "Only in this browser. VS Code goes on by itself."
      : recording || manual
        ? undefined
        : chosen
          ? "It starts once you use the page."
          : suggestion === undefined
            ? "Not a website."
            : "Kavri would send the repo or the site's name. Never the address, title, or page.",
  );
  get("add").hidden = paused || manual || chosen || suggestion === undefined;
  get("resume").hidden = !paused;
  get("pause").hidden = paused || manual || sites.length === 0 || !get("add").hidden;
  if (get("pause").hidden) openLengths(false);

  if (running) {
    say("running-name", running.task ? `${running.task.key} ${running.task.name}` : shortKey(running.context.key));
    say("running-detail", [running.task && shortKey(running.context.key), running.context.branch, `since ${time.format(running.start)}`].filter(Boolean).join(", "));
  }
  get("gap").hidden = !connected || !gap || choosing;
  if (gap) {
    say("gap-text", `${gap.away ? "Away" : "Nothing recorded"} ${time.formatRange(gap.start, gap.end)}. Was it work?`);
    document.querySelector<HTMLElement>("[data-choice=same]")!.title = shortKey(gap.label);
  }
  get("today").hidden = !connected || !today || choosing;
  get("lines").replaceChildren(
    ...(today?.lines ?? []).slice(0, MOST_LINES).map(({ label, start, length }) => {
      const [item, name, at, long] = [document.createElement("li"), document.createElement("span"), document.createElement("small"), document.createElement("span")];
      name.textContent = shortKey(label);
      at.textContent = time.format(start);
      long.textContent = formatDuration(length);
      name.append(" ", at);
      item.append(name, long);
      return item;
    }),
  );
  get("foot").hidden = !connected;
  say("update", update?.text);
  get("show-update").hidden = !update;
  tick();
}

/** Only the numbers that move. */
function tick() {
  const { running, today } = view;
  if (running) say("clock", clock(Date.now() - running.start));
  if (today) say("total", formatDuration(today.total + (running ? Math.max(0, Date.now() - Math.max(running.start, today.dayStart)) : 0)));
}

/** Shows what went wrong, or what was done. */
async function send(message: Ask, done = ""): Promise<Answer> {
  const answer = await ask(message);
  draw(answer.view);
  say("said", answer.error ?? done);
  return answer;
}

const openPage = (url: string): void => void chrome.tabs.create({ url }).then(() => window.close());
const openLengths = (on: boolean) => {
  get("lengths").hidden = !on;
  get("pause").ariaExpanded = String(on);
};

function chooseWork() {
  choosing = true;
  const here = labelOf(tab?.url, view.sites);
  const tasks = openTasks(view.tasks, here === undefined ? undefined : { key: here });
  const found = view.suggestsTasks ? suggestTask(`${tab?.title ?? ""} ${tab?.url ?? ""}`, tasks) : undefined;
  task.replaceChildren(new Option("No task", ""), ...tasks.map(({ id, key, name }) => new Option(`${key} ${name}`, id)));
  task.value = found?.id ?? "";
  get("task-field").hidden = tasks.length === 0;
  say("suggested", found && `${found.key} is on this page. The page is only looked at here.`);
  work.value = shortKey(here ?? view.label ?? found?.projectName ?? "");
  draw(view);
  work.focus();
}

get("settings").onclick = get("connect").onclick = () => {
  if (view?.signingIn) return openPage(view.signingIn.page);
  void chrome.runtime.openOptionsPage().then(() => window.close());
};
// The browser closes this popup when it asks for access, so sites are added on the settings page.
get("add").onclick = () => openPage(`options.html#${encodeURIComponent(suggestion!)}`);
get("open").onclick = () => openPage(`${view.server}/#timesheet`);
get("show-update").onclick = () => openPage(view.update!.url);
get("pause").onclick = () => openLengths(get("lengths").hidden === true);
get("resume").onclick = () => void send({ type: "resume" });
get("open-timer").onclick = chooseWork;
get("stop").onclick = () => void send({ type: "stop" }, "Timer saved");
get("cancel").onclick = () => {
  choosing = false;
  draw(view);
};
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-minutes]")) {
  const minutes = Number(button.dataset.minutes);
  button.onclick = () => void send({ type: "pause", ...(minutes > 0 && { minutes }) });
}
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-choice]")) {
  button.onclick = () => view.gap && void send({ type: "gap", start: view.gap.start, choice: button.dataset.choice as "same" | "call" | "leave" }, button.dataset.choice === "leave" ? "Left out" : "Added");
}
get("gap-other").onclick = () => {
  const open = get("other").hidden === true;
  get("other").hidden = !open;
  get("gap-other").ariaExpanded = String(open);
  if (open) get("other-text").focus();
};

/** Keeps a form from being sent twice. */
function onSubmit(id: string, work: () => Promise<unknown>) {
  const form = get<HTMLFormElement>(id);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const button = form.querySelector<HTMLButtonElement>("button:not([type=button])")!;
    button.disabled = true;
    void work().finally(() => (button.disabled = false));
  });
}
onSubmit("other", async () => {
  if (view.gap) await send({ type: "gap", start: view.gap.start, choice: "other", label: get<HTMLInputElement>("other-text").value }, "Added");
  get("other").hidden = true;
});
onSubmit("timer", async () => {
  const here = labelOf(tab?.url, view.sites);
  // An unchanged suggestion keeps the whole name of the repo, so the time lands on its project.
  const label = here !== undefined && work.value.trim() === shortKey(here) ? here : work.value;
  const { error } = await send({ type: "start", label, ...(task.value && { taskId: task.value }) });
  if (!error) choosing = false;
  draw(view);
});
onSubmit("note", async () => {
  const text = get<HTMLInputElement>("note-text");
  if (!text.value.trim()) return;
  await send({ type: "note", text: text.value }, "Note added");
  text.value = "";
});

draw((await ask({ type: "view" })).view);
if (view!.server) draw((await ask({ type: "refresh" })).view);
setInterval(tick, 1_000);
