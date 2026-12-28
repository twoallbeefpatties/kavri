import { askToSignIn, DiskQueue, loadReview, loadTasks, readServer, sendEvents, sendMarks, sendRepos, waitForSignIn, type Connection, type RepoId, type SignInRequest } from "@kavri/client";
import {
  contextForTask,
  dayRange,
  defaultSessionOptions,
  folderContext,
  formatDuration,
  isOnBranch,
  openTasks,
  repoContext,
  shortKey,
  Tracker,
  RELEASES,
  updateFor,
  uploadQueue,
  type NewEvent,
  type NewMark,
  type Range,
  type Review,
  type Timer,
  type TimerTask,
  type WorkContext,
} from "@kavri/core";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { CommitGate, type OwnCommit } from "./commits.js";
import { Git } from "./git.js";
import { idleClock, LastInput, LOOK_AGAIN_MS, noClock, SLEPT_MS } from "./idle-clock.js";
import { readLink } from "./link.js";
import { moveOldRecords, OLD_ID } from "./old-name.js";
import { PAGE_COMMANDS, type FromPage } from "./messages.js";
import { HEARTBEAT_MS, Recorder } from "./recorder.js";
import { readSettings, saveSetting, serverUrl } from "./settings.js";
import { SettingsPage } from "./settings-page.js";
import { SharedState } from "./shared-state.js";
import { Sidebar } from "./sidebar.js";
import { downloadExtension } from "./update.js";
import { clock, contextFrom, dayView, lastGap, nameOf, statusLabel, taskName, type Gap, type GapChoice, type Mode, type Problem, type View } from "./view.js";

/** Working this long while paused, the person may have forgotten it. */
const FORGOT_PAUSE_MINUTES = 30;
const GAP_CHOICES: readonly GapChoice[] = ["same", "call", "other", "leave"];
const TOKEN_KEY = "deviceToken";
/** The server that the token is for. Beside the token, since other windows see a change there at once. */
const TOKEN_URL_KEY = "deviceTokenServer";
const TASKS_KEY = "tasks";
const IDLE_KEY = "idleMinutes";
const AWAY_KEY = "awayMinutes";
const STOPS_KEY = "takesStops";
const timeOfDay = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export async function activate(extension: vscode.ExtensionContext) {
  const log = vscode.window.createOutputChannel("Kavri", { log: true });
  const status = vscode.window.createStatusBarItem("kavri.status", vscode.StatusBarAlignment.Right, 100);
  status.name = "Kavri";
  status.command = "kavri.menu";
  // A higher number sits further left, so this is right beside the time.
  const stopItem = vscode.window.createStatusBarItem("kavri.stop", vscode.StatusBarAlignment.Right, 100.1);
  stopItem.name = "Kavri: Stop Timer";
  stopItem.text = "$(debug-stop) Stop";
  stopItem.tooltip = "Stop the timer";
  stopItem.command = "kavri.stopTimer";

  const folder = extension.globalStorageUri.fsPath;
  const events = new DiskQueue<NewEvent>(folder);
  const marks = new DiskQueue<NewMark>(join(folder, "marks"));
  const tracker = new Tracker({
    state: new SharedState(join(folder, "state.json")),
    save: saveMark,
    newId: randomUUID,
    idleMinutes: () => idleMinutes,
    reportsAway: () => awayMinutes !== undefined,
    reportsStops: () => takesStops,
  });
  // Elsewhere, it would tell about the computer that the extension runs on, not the one in front of the person.
  const here = vscode.env.remoteName === undefined && vscode.env.uiKind === vscode.UIKind.Desktop;
  const clockHere = here ? idleClock() : noClock;
  const git = new Git();
  const gate = new CommitGate();
  const sidebar = new Sidebar(extension.extensionUri, fromPage);
  const settingsPage = new SettingsPage(
    extension.extensionUri,
    () => ({
      settings: readSettings(),
      server: {
        url: serverUrl(),
        state: problem?.text ?? "Connected. Everything is uploaded.",
        connected: problem?.icon !== "plug",
      },
    }),
    fromPage,
  );
  extension.subscriptions.push(log, status, stopItem, git, settingsPage, clockHere);
  const moved = await moveOldRecords(folder);
  if (moved > 0) log.info(`Brought over ${moved} records that Tymora had not uploaded`);
  await events.open();
  await marks.open();
  // VS Code keeps the keys encrypted. A record is still saved without them, and never lost over this.
  const keys = { read: (id: string) => extension.secrets.get(`queue-${id}`), write: (id: string, secret: string) => extension.secrets.store(`queue-${id}`, secret) };
  try {
    await events.protect(keys);
    await marks.protect(keys);
  } catch (error) {
    log.error("What waits to be uploaded could not be encrypted", error instanceof Error ? error.message : "");
  }

  // --- What is being worked on

  let lastUri: vscode.Uri | undefined;

  function contextFor(uri: vscode.Uri): WorkContext | "loading" | undefined {
    const repo = git.repoFor(uri);
    if (repo && repo !== "loading") return repoContext(repo);
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    return folder && (repo ?? folderContext(folder.name));
  }

  /** The file in front, or the last one that was, so terminals and settings count toward the same work. */
  function currentContext(): WorkContext | undefined {
    const candidates = [
      vscode.window.activeTextEditor?.document.uri,
      vscode.window.activeNotebookEditor?.notebook.uri,
      lastUri,
      ...(vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri),
    ];
    for (const uri of candidates) {
      const context = uri && contextFor(uri);
      if (context === "loading") return undefined;
      if (context) {
        lastUri = uri;
        return context;
      }
    }
    return undefined;
  }

  /** What automatic recording may save now. Going to a skipped repo ends the session before it. */
  function recordable(): WorkContext | undefined {
    if (readSettings().trackingMode === "manual" || tracker.paused) return undefined;
    const context = currentContext();
    if (!context || !isSkipped(context)) return context;
    tracker.endSession("skipped");
    return undefined;
  }

  const isSkipped = (context: WorkContext) => readSettings().skipRepos.includes(context.key);

  // --- Saving and uploading

  let uploading: Promise<void> | undefined;
  let uploadAgain = false;
  let problem: Problem | undefined;
  /** Waiting for the person to allow this device in their browser. */
  let request: SignInRequest | undefined;
  let stopSignIn = false;
  let refusedCount = 0;
  let lockedCount = 0;
  let waitingCount = 0;
  /** Marks being written to disk, and how many there have been, to tell if an answer is out of date. */
  let savingMarks = 0;
  let markCount = 0;
  let loaded: { day: Range; review: Review } | undefined;
  /** Kept between restarts, so a task can be chosen while the server is out of reach. */
  let tasks = extension.globalState.get<TimerTask[]>(TASKS_KEY, []);
  /** Set for the person in the web app. */
  let idleMinutes = extension.globalState.get<number>(IDLE_KEY);
  /** Unknown until a server that understands breaks has answered. */
  let awayMinutes = extension.globalState.get<number>(AWAY_KEY);
  /** Whether the server takes the reason that recording stopped. An older one refuses it. */
  let takesStops = extension.globalState.get<boolean>(STOPS_KEY, false);
  /** How far this computer's clock is ahead of the server's. */
  let clockAhead = 0;
  /** The server's release, once it has said. */
  let serverRelease: string | undefined;
  /** When this computer last had input, if it tells. */
  let lastInput: number | undefined;
  /** Repos with time recorded in this window, and the server that knows about each. */
  const repoIds = new Map<string, RepoId & { sentTo?: string }>();
  /** Start of a timer the server has not confirmed yet. */
  let unconfirmed: number | undefined;

  /** Only for repos whose time is recorded, so a skipped one is never mentioned. */
  async function noteRepo({ key }: WorkContext, uri: vscode.Uri | undefined) {
    const firstCommit = uri && (await git.firstCommit(uri));
    const id = `${firstCommit} ${key}`;
    if (firstCommit && !repoIds.has(id)) repoIds.set(id, { key, firstCommit });
  }

  function saveEvent(event: NewEvent) {
    void noteRepo(event.context, lastUri);
    log.debug(`Recorded ${event.context.key} ${event.context.branch ?? ""}`);
    tracker.recorded();
    events.add(event).then(upload, cannotSave);
  }

  function saveMark(mark: NewMark) {
    log.debug(`Saved a ${mark.kind}`);
    markCount++;
    savingMarks++;
    marks
      .add(mark)
      .finally(() => savingMarks--)
      .then(upload, cannotSave);
  }

  /** Shown beside time, never counted as time, and only while time here is being recorded. */
  function saveCommits(root: vscode.Uri, commits: OwnCommit[]) {
    const { recordCommits, trackingMode } = readSettings();
    const context = contextFor(root);
    const recording = trackingMode === "manual" ? tracker.running !== undefined : !tracker.paused;
    if (!context || context === "loading") return;
    // Git tells of earlier commits again with the next one, so those made while this was off stay out for good.
    const wanted = gate.pass(commits, recordCommits && recording && !isSkipped(context));
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    for (const { id, at, subject } of wanted) {
      saveMark({ id, at, timeZone, actor: { type: "person" }, kind: "commit", context, text: subject });
    }
  }

  function cannotSave(error: unknown) {
    log.error("Could not save on this computer", error instanceof Error ? error.message : "");
    problem = {
      icon: "error",
      text: "Kavri cannot save on this computer.",
      fix: { title: "Show log", command: "kavri.showLog" },
    };
    render();
  }

  function upload(): Promise<void> {
    // Something saved while an upload is ending would otherwise wait for the next heartbeat.
    if (uploading) uploadAgain = true;
    uploading ??= (async () => {
      do {
        uploadAgain = false;
        await runUpload();
      } while (uploadAgain);
    })()
      .catch((error: unknown) => log.error("Upload stopped", error instanceof Error ? error.message : ""))
      .finally(() => (uploading = undefined));
    return uploading;
  }

  async function runUpload() {
    const token = await extension.secrets.get(TOKEN_KEY);
    const before = problem?.text;
    const url = serverUrl();
    let server = token && (await extension.secrets.get(TOKEN_URL_KEY));
    // A token from before this was kept is for the address that is there now.
    if (token && !server) await extension.secrets.store(TOKEN_URL_KEY, (server = url));
    // The setting can change without signing in, such as by hand. Neither the token nor what waits goes to another server.
    const moved = token !== undefined && server !== url;
    problem = token && !moved
      ? await exchange({ url, token, onClock: (ahead) => (clockAhead = ahead), onRelease: (release) => (serverRelease = release) })
      : {
          icon: "plug",
          text: moved ? "The server's address changed. Sign in there. Time is kept on this computer." : "Not connected to a server yet. Time is kept on this computer.",
          fix: { title: "Sign in", command: "kavri.connect" },
        };
    if (problem?.text !== before) {
      if (problem) log.warn(problem.text);
      else log.info("Uploading again");
    }
    const [event, mark] = await Promise.all([events.counts(), marks.counts()]);
    waitingCount = event.waiting + mark.waiting;
    const locked = event.locked + mark.locked;
    if (locked !== lockedCount) log.warn(`${locked} records wait for a key that this VS Code does not have. They were made from another computer, or its secret storage was cleared`);
    lockedCount = locked;
    refusedCount = event.refused + mark.refused;
    render();
    remind();
  }

  /** Uploads what is waiting, then loads today. Returns what went wrong, if anything did. */
  async function exchange(connection: Connection): Promise<Problem | undefined> {
    const results = [
      await uploadQueue(events, (items) => sendEvents(connection, items)),
      await uploadQueue(marks, (items) => sendMarks(connection, items)),
    ];
    const refused = results.reduce((sum, result) => sum + result.refused, 0);
    if (refused) {
      log.warn(`The server refused ${refused}. They are kept on this computer.`);
      void vscode.window.showWarningMessage(
        `Kavri's server refused ${refused} record(s). They are kept on this computer. After updating the server, run "Kavri: Retry Refused Activity".`,
      );
    }
    const failed = results.find((result) => result.status !== "done");
    if (failed) return problemFrom(failed);

    const asked = markCount;
    const day = dayRange(new Date());
    const review = await loadReview(connection, day.start, day.end);
    if ("status" in review) return problemFrom(review);
    loaded = { day, review };
    if (review.idleMinutes !== idleMinutes) {
      idleMinutes = review.idleMinutes;
      void extension.globalState.update(IDLE_KEY, idleMinutes);
    }
    if (review.awayMinutes !== awayMinutes) {
      awayMinutes = review.awayMinutes;
      void extension.globalState.update(AWAY_KEY, awayMinutes);
    }
    if ((review.stops !== undefined) !== takesStops) {
      takesStops = review.stops !== undefined;
      void extension.globalState.update(STOPS_KEY, takesStops);
    }
    // A mark made since then is not in the answer, so what this device knows is newer.
    if (savingMarks === 0 && markCount === asked && (await marks.counts()).waiting === 0) {
      const running = review.running.find((timer) => timer.actor.type === "person");
      tracker.sync(running);
      if (unconfirmed !== undefined && running?.start !== unconfirmed) {
        void vscode.window.showWarningMessage(
          "Kavri's server is not using the timer you started. Check that this computer's clock is right.",
        );
      }
      unconfirmed = undefined;
    }
    const found = await loadTasks(connection);
    // The address may have changed while waiting, and a task belongs to one server.
    if (!("status" in found) && connection.url === serverUrl()) keepTasks(found);
    const unsent = [...repoIds.values()].filter((repo) => repo.sentTo !== connection.url).slice(0, 100);
    if (unsent.length > 0 && (await sendRepos(connection, unsent.map(({ key, firstCommit }) => ({ key, firstCommit }))))) {
      for (const repo of unsent) repo.sentTo = connection.url;
    }
    return clockProblem();
  }

  /** Said, never corrected: only the person knows which clock is right. */
  function clockProblem(): Problem | undefined {
    if (Math.abs(clockAhead) <= defaultSessionOptions.clockToleranceMs) return undefined;
    const off = `This computer's clock is ${formatDuration(Math.abs(clockAhead))} ${clockAhead > 0 ? "ahead of" : "behind"} the server's`;
    return {
      icon: "warning",
      text: `${off}, so time is ${clockAhead > 0 ? "left out" : "saved at the wrong hour"}. Set the clock right.`,
      fix: { title: "Show log", command: "kavri.showLog" },
    };
  }

  function keepTasks(found: TimerTask[]) {
    if (JSON.stringify(found) === JSON.stringify(tasks)) return;
    tasks = found;
    void extension.globalState.update(TASKS_KEY, found);
  }

  function problemFrom(result: { status: string; message?: string }): Problem {
    if (result.status === "unauthorized") {
      return {
        icon: "warning",
        text: "The server no longer accepts this device. Time is kept on this computer.",
        fix: { title: "Sign in again", command: "kavri.connect" },
      };
    }
    return {
      icon: "cloud-offline",
      text: `${result.message ?? "Could not reach the server"}. Time is kept on this computer.`,
      fix: { title: "Try again", command: "kavri.retry" },
    };
  }

  // --- What is shown

  let view: View;

  function buildView(): View {
    const { trackingMode: mode, fillLabel } = readSettings();
    const context = currentContext();
    const { paused, running } = tracker;
    const now = Date.now();
    const day = dayRange(new Date(now));
    // Yesterday's list must not show as today's while the server is out of reach.
    const review = loaded?.day.start === day.start ? loaded.review : undefined;
    const { busyUntil: _, ...today } = dayView(review, day, now, tasks);
    return {
      mode,
      paused,
      pausedUntil: tracker.pausedUntil,
      problem,
      signingIn: request?.code,
      recording: paused ? "paused" : !context ? "nothing" : isSkipped(context) ? "skipped" : "on",
      running: running && { context: running.context, start: running.start, task: taskName(tasks, running.taskId) },
      here: fillLabel ? context : undefined,
      tasks: openTasks(tasks, context),
      seesBreaks: clockHere.works,
      update: ownUpdate(),
      gap: review && mode === "automatic" && !running ? lastGap(review, day, tracker.settled) : undefined,
      ...today,
    };
  }

  function render() {
    view = buildView();
    sidebar.show(view);
    settingsPage.update();
    for (const [key, value] of [["mode", view.mode], ["paused", view.paused], ["running", !!view.running], ["canUpdate", !!view.update?.release]] as const) {
      void vscode.commands.executeCommand("setContext", `kavri.${key}`, value);
    }
    const kept = `${waitingCount} waiting to upload${refusedCount ? `, ${refusedCount} refused` : ""}. Nothing is lost.`;
    status.tooltip = [
      view.running
        ? `Timer: ${nameOf(view.running.context)}${view.running.task ? `\n${view.running.task.key} ${view.running.task.name}` : ""}`
        : stateText(view),
      problem ? `${problem.text} ${kept}` : refusedCount ? kept : "Everything is uploaded.",
    ].join("\n");
    status.accessibilityInformation = { label: `Kavri, ${view.running ? "timer running" : stateText(view)}`, role: "button" };
    if (view.running) stopItem.show();
    else stopItem.hide();
    drawStatus();
    status.show();
  }

  const ownUpdate = () => updateFor("the extension", String(extension.extension.packageJSON.version), serverRelease);

  function drawStatus() {
    const { running, session, mode, recording } = view;
    const automatic = mode === "automatic";
    const icon = problem?.icon ?? (running ? "clock" : automatic && recording === "paused" ? "debug-pause" : "watch");
    const text = running
      ? `${clock(Date.now() - running.start)} ${statusLabel(running.context)}`
      : automatic && recording === "on" && session
        ? `${formatDuration(session.length)} ${statusLabel(session.context)}`
        : stateText(view);
    status.text = readSettings().showTime ? `$(${icon}) ${text}` : `$(${icon})`;
  }

  // --- Timers

  function startTimer(context: WorkContext, at?: number, taskId?: string) {
    unconfirmed = tracker.start(context, at, taskId);
    if (currentContext()?.key === context.key) void noteRepo(context, lastUri);
    render();
  }

  function stopTimer(at?: number) {
    unconfirmed = undefined;
    tracker.stop(at);
    render();
  }

  /** The open repo and tasks to choose from, or anything typed instead. */
  async function askAndStart() {
    const work = await askWork("What are you working on?", "Start");
    if (work) startTimer(work.context, undefined, work.taskId);
  }

  async function askWork(title: string, verb: string): Promise<{ context: WorkContext; taskId?: string } | undefined> {
    const here = readSettings().fillLabel ? currentContext() : undefined;
    return new Promise<{ context: WorkContext; taskId?: string } | undefined>((resolve) => {
      type Choice = vscode.QuickPickItem & { work?: { context: WorkContext; taskId?: string } };
      const plain = (text: string) => text.replaceAll("$(", "$ (");
      const pick = vscode.window.createQuickPick<Choice>();
      const repo: Choice[] = here
        ? [{ label: `$(repo) ${plain(shortKey(here.key))}`, description: plain(here.branch ?? ""), work: { context: here } }]
        : [];
      const choices = openTasks(tasks, currentContext()).map((task) => ({
        task,
        choice: {
          label: `$(tasklist) ${plain(`${task.key} ${task.name}`)}`,
          description: plain(task.projectName),
          work: { context: contextForTask(task, currentContext()), taskId: task.id },
        } satisfies Choice,
      }));
      const [first, ...others] = choices;
      const onBranch = first && isOnBranch(first.task, currentContext());
      const known: Choice[] = [
        ...(onBranch ? [first.choice] : []),
        ...repo,
        ...(others.length || (first && !onBranch) ? [{ label: "Tasks", kind: vscode.QuickPickItemKind.Separator }] : []),
        ...(onBranch ? others : choices).map(({ choice }) => choice),
      ];
      const show = (typed: string) => {
        const context = contextFrom(typed, here);
        pick.items = context
          ? [...known, { label: `$(edit) ${verb} "${plain(typed.trim())}"`, alwaysShow: true, work: { context } }]
          : known;
      };
      pick.title = title;
      pick.placeholder = "Choose a task, or type a label such as a client or a call";
      pick.matchOnDescription = true;
      pick.onDidChangeValue(show);
      pick.onDidAccept(() => {
        resolve(pick.selectedItems[0]?.work);
        pick.hide();
      });
      pick.onDidHide(() => {
        resolve(undefined);
        pick.dispose();
      });
      show("");
      pick.show();
    });
  }

  /** Counts a gap as the person says. It is saved as a timer, which is all that a device may add. */
  async function decideGap(gap: Gap, choice: GapChoice) {
    const { context, taskId } = gap.before;
    const work =
      choice === "same"
        ? { context, ...(taskId && { taskId }) }
        : choice === "call"
          ? { context: { key: "Call" } }
          : choice === "other"
            ? await askWork(`What was ${timeOfDay.format(gap.start)} to ${timeOfDay.format(gap.end)}?`, "Count as")
            : undefined;
    // The picker was closed, or another window or a second click was first.
    if ((choice === "other" && !work) || tracker.settled.some(({ start }) => start === gap.start)) return;
    tracker.settle({ start: gap.start, end: gap.end });
    if (work) tracker.add(gap, work.context, work.taskId);
    render();
  }

  async function addNote() {
    const text = await vscode.window.showInputBox({
      title: "Add a note to your day",
      validateInput: (value) => (value.trim().length > 2000 ? "Use 2000 characters at most" : undefined),
    });
    if (!text?.trim()) return;
    tracker.note(text.trim());
    vscode.window.setStatusBarMessage("Kavri: note added", 3000);
  }

  function checkAway() {
    const { trackingMode, whenAway } = readSettings();
    const timer = tracker.running;
    if (trackingMode !== "manual" || whenAway === "keep" || !timer) return;
    const left = tracker.awaySince();
    if (left !== undefined && whenAway === "stop") return void stopAway(timer, left);
    // Nobody would see the question in a window behind others.
    const away = vscode.window.state.focused ? tracker.takeBreak() : undefined;
    if (away && whenAway === "stop") void stopAway(timer, away.from);
    else if (away) void askAboutAway(timer, away.from, away.to);
  }

  let looking: Promise<void> | undefined;
  let looked = false;
  const inputs = new LastInput();
  /** Finds out when this computer last had input. */
  function look(): Promise<void> {
    looking ??= clockHere
      .read()
      .then((idle) => {
        lastInput = idle === undefined ? undefined : inputs.at(idle, Date.now());
        if (lastInput === undefined) return;
        tracker.observe(lastInput, !looked);
        looked = true;
      })
      .finally(() => (looking = undefined));
    return looking;
  }

  async function stopAway(timer: Timer, left: number) {
    stopTimer(left);
    const keep = "Keep the time";
    const answer = await vscode.window.showInformationMessage(
      `Stopped the timer for ${nameOf(timer.context)} at ${timeOfDay.format(left)}, when you were last here.`,
      keep,
    );
    // A moment later, or the stop could be read after this start and end it.
    if (answer === keep && !tracker.running) startTimer(timer.context, left + 1, timer.taskId);
  }

  async function askAboutAway(timer: Timer, left: number, back: number) {
    const stop = `Stop at ${timeOfDay.format(left)}`;
    const leaveOut = "Leave out the break";
    const answer = await vscode.window.showInformationMessage(
      `You were away for ${formatDuration(back - left)} while the timer for ${nameOf(timer.context)} ran.`,
      "Keep the time",
      stop,
      leaveOut,
    );
    // The timer may have been stopped or changed before the answer.
    if (tracker.running?.start !== timer.start) return;
    if (answer === stop || answer === leaveOut) stopTimer(left);
    if (answer === leaveOut) startTimer(timer.context, back, timer.taskId);
  }

  /** Runs after an upload, so time recorded on another device is known first. */
  function remind() {
    const { trackingMode, remindAfterMinutes } = readSettings();
    const { focused, active } = vscode.window.state;
    const context = currentContext();
    if (trackingMode === "automatic" && focused && context && !isSkipped(context) && tracker.forgotPause(FORGOT_PAUSE_MINUTES)) void askAboutPause();
    if (trackingMode !== "manual" || !focused || !active || !context || isSkipped(context)) return;
    const busyUntil = dayView(loaded?.review, dayRange(new Date()), Date.now()).busyUntil;
    const since = tracker.untimedSince(remindAfterMinutes, busyUntil);
    if (since !== undefined) void offerTimer(context, since);
  }

  async function askAboutPause() {
    const again = "Resume recording";
    const answer = await vscode.window.showInformationMessage("Kavri is still paused, so your work is not being recorded.", again, "Stay paused");
    if (answer === again && tracker.paused) resume();
  }

  async function offerTimer(context: WorkContext, since: number) {
    const start = `Start from ${timeOfDay.format(since)}`;
    const answer = await vscode.window.showInformationMessage(
      `You have been working in ${shortKey(context.key)} since ${timeOfDay.format(since)} with no timer.`,
      start,
      "Not now",
    );
    if (answer === start && !tracker.running) startTimer(context, since);
  }

  // --- Modes

  async function setMode(mode: Mode) {
    if (mode === "manual") recorder.recordNow();
    await saveSetting("trackingMode", mode);
  }

  async function pause() {
    const choice = await vscode.window.showQuickPick(
      [{ label: "Until I resume" }, { label: "For 30 minutes", minutes: 30 }, { label: "For 1 hour", minutes: 60 }],
      { title: "Pause recording" },
    );
    if (!choice) return;
    recorder.recordNow();
    tracker.pause(choice.minutes);
    render();
  }

  function resume() {
    tracker.resume();
    recorder.recordNow();
    render();
  }

  // --- Menu

  async function showMenu() {
    const automatic = view.mode === "automatic";
    type Choice = vscode.QuickPickItem & { command: string };
    const choices: Choice[] = [
      ...(problem ? [{ label: `$(${problem.icon}) ${problem.fix.title}`, description: problem.text, command: problem.fix.command }] : []),
      view.running
        ? { label: "$(debug-stop) Stop timer", description: statusLabel(view.running.context), command: "kavri.stopTimer" }
        : { label: "$(play) Start a timer", description: view.here ? statusLabel(view.here) : "", command: "kavri.startTimer" },
      ...(view.running ? [{ label: "$(play) Start another timer", description: "Stops this one", command: "kavri.startTimer" }] : []),
      { label: "$(note) Add a note", command: "kavri.addNote" },
      ...(automatic
        ? [
            view.paused
              ? { label: "$(debug-continue) Resume recording", command: "kavri.resume" }
              : { label: "$(debug-pause) Pause recording", command: "kavri.pause" },
          ]
        : []),
      automatic
        ? { label: "$(arrow-swap) Switch this device to manual", description: "Now automatic", command: "kavri.useManual" }
        : { label: "$(arrow-swap) Switch this device to automatic", description: "Now manual", command: "kavri.useAutomatic" },
      {
        label: "$(checklist) Review today",
        description: view.toReview ? `${view.toReview} waiting` : "",
        command: "kavri.reviewToday",
      },
      { label: "$(gear) Device settings", command: "kavri.openSettings" },
    ];
    const choice = await vscode.window.showQuickPick(choices, {
      title: "Kavri",
      placeHolder: view.running ? `Timer running for ${nameOf(view.running.context)}` : stateText(view),
    });
    if (choice) await vscode.commands.executeCommand(choice.command);
  }

  // --- Sidebar and settings page

  /** Pages show labels from other devices, so what they send is checked like any other input. */
  function fromPage(message: FromPage) {
    switch (message.type) {
      case "command":
        if (PAGE_COMMANDS.some((command) => command === message.command)) void vscode.commands.executeCommand(message.command);
        return;
      case "start": {
        const { key, branch } = message.context;
        if (typeof key === "string" && key) {
          const taskId = tasks.find(({ id }) => id === message.taskId)?.id;
          startTimer({ key, ...(typeof branch === "string" && branch ? { branch } : {}) }, undefined, taskId);
        }
        return;
      }
      case "note":
        if (typeof message.text === "string" && message.text.trim()) tracker.note(message.text.trim().slice(0, 2000));
        return;
      case "gap":
        if (view.gap?.start === message.start && GAP_CHOICES.includes(message.choice)) void decideGap(view.gap, message.choice);
        return;
      case "mode":
        void setMode(message.mode === "manual" ? "manual" : "automatic");
        return;
      case "set":
        if (message.key === "remindAfterMinutes" && typeof message.value === "number") void saveSetting(message.key, message.value);
        if (message.key === "whenAway" && (message.value === "ask" || message.value === "keep" || message.value === "stop")) {
          void saveSetting(message.key, message.value);
        }
        if ((message.key === "fillLabel" || message.key === "showTime" || message.key === "recordCommits") && typeof message.value === "boolean") {
          void saveSetting(message.key, message.value);
        }
    }
  }

  async function chooseSkippedRepos() {
    const { skipRepos } = readSettings();
    const here = currentContext();
    // Timers can have any label, so only recorded activity, or a label with a branch, is sure to be a repo.
    const recent = loaded
      ? [...loaded.review.drafts.filter((draft) => draft.source === "activity"), ...loaded.review.entries.filter((entry) => entry.automatic && entry.context.branch)].filter(
          ({ actor }) => actor.type === "person",
        )
      : [];
    const repos = [...new Set([...(here ? [here.key] : []), ...skipRepos, ...recent.map(({ context }) => context.key)])];
    if (repos.length === 0) {
      void vscode.window.showInformationMessage("Open a repo first, then choose it here.");
      return;
    }
    const chosen = await vscode.window.showQuickPick(
      repos.map((key) => ({ label: key.replaceAll("$(", "$ ("), key, picked: skipRepos.includes(key) })),
      { title: "Repos to skip", placeHolder: "Automatic recording leaves out the ones you tick", canPickMany: true },
    );
    if (chosen) await saveSetting("skipRepos", chosen.map((item) => item.key));
  }

  async function reviewToday() {
    const url = serverUrl();
    const now = new Date();
    const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
    if (isWebAddress(url)) await vscode.env.openExternal(vscode.Uri.parse(`${url.replace(/[/#?]+$/, "")}/#timesheet/${today}`, true));
    else void vscode.window.showErrorMessage(`"${url}" is not a web address. Change it in the device settings.`);
  }

  // --- Commands

  let signingIn = false;

  /** Asks for the address, then the server's own page asks for the rest. */
  async function connect() {
    const typed = await vscode.window.showInputBox({
      title: "Sign in to Kavri",
      prompt: "Address of your server. Its sign-in page opens in your browser.",
      value: serverUrl(),
      placeHolder: "https://kavri.example.com",
      ignoreFocusOut: true,
      validateInput: (value) => {
        const server = readServer(value);
        return "problem" in server ? `${server.problem}.` : undefined;
      },
    });
    const server = typed === undefined ? undefined : readServer(typed);
    if (server && "url" in server) await signIn(server.url);
  }

  /** The person signs in on the server's page, however their account asks for it, and allows this device there. */
  async function signIn(url: string) {
    if (signingIn) return showSignIn();
    signingIn = true;
    stopSignIn = false;
    try {
      const asked = await askToSignIn(url, `${hostname()}, ${vscode.env.appName}`);
      if ("problem" in asked) return void vscode.window.showErrorMessage(`Kavri is not connected: ${asked.problem}.`);
      request = asked;
      render();
      // The notification below can be hidden, such as by Do Not Disturb, and the person has to compare the code.
      await showSignIn();
      await openSignInPage();
      const answer = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, cancellable: true, title: `Sign in to Kavri in your browser, and check that it shows ${asked.code}` },
        (_, cancel) => waitForSignIn(url, asked, () => stopSignIn || cancel.isCancellationRequested),
      );
      if (!answer) return;
      if ("problem" in answer) return void vscode.window.showErrorMessage(`Kavri is not connected: ${answer.problem}.`);
      if (serverUrl() !== url) {
        // A token belongs to one server, so the old one must not be sent to the new one.
        await extension.secrets.delete(TOKEN_KEY);
        await vscode.workspace.getConfiguration("kavri").update("serverUrl", url, vscode.ConfigurationTarget.Global);
      }
      await extension.secrets.store(TOKEN_URL_KEY, url);
      await extension.secrets.store(TOKEN_KEY, answer.token);
      void vscode.window.showInformationMessage(`Kavri is connected to ${url}.`);
    } finally {
      signingIn = false;
      request = undefined;
      render();
    }
  }

  const showSignIn = async () => void (await vscode.commands.executeCommand("kavri.sidebar.focus"));

  async function openSignInPage() {
    if (request) await vscode.env.openExternal(vscode.Uri.parse(request.page, true));
  }

  /** The web app's link to VS Code. Any page can open one, so the person has to agree to the address. */
  async function openLink(uri: vscode.Uri) {
    const link = readLink(uri.path, uri.query);
    if (!link) return void vscode.window.showErrorMessage('Kavri could not read that link. Run "Kavri: Sign In" and enter your server\'s address.');
    const { url } = link;
    const before = serverUrl();
    const moves = before !== url && (await extension.secrets.get(TOKEN_KEY)) !== undefined;
    const agree = "Sign in";
    const answer = await vscode.window.showInformationMessage(
      `Connect Kavri to ${url}?`,
      {
        modal: true,
        detail: `The time and notes you record in VS Code will be sent there.${moves ? ` It takes the place of ${before}.` : ""} Only agree if this is your own Kavri.`,
      },
      agree,
    );
    if (answer === agree) await signIn(url);
  }

  async function retry() {
    await upload();
    if (problem) vscode.window.setStatusBarMessage(`Kavri: ${problem.text}`, 5000);
  }

  let updating = false;
  async function update() {
    const { release, url } = ownUpdate() ?? {};
    if (!release || !url || updating) return;
    updating = true;
    try {
      const path = join(extension.globalStorageUri.fsPath, "update.vsix");
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Installing Kavri ${release}` }, async () => {
        await downloadExtension(release, path);
        await vscode.commands.executeCommand("workbench.extensions.installExtension", vscode.Uri.file(path));
      });
      await rm(path, { force: true });
      const reload = "Reload window";
      const answer = await vscode.window.showInformationMessage(`Kavri ${release} is installed. Reload to use it.`, reload);
      if (answer === reload) await vscode.commands.executeCommand("workbench.action.reloadWindow");
    } catch (error) {
      log.error("Could not install the update", error instanceof Error ? error.message : "");
      const show = "Open its page";
      const answer = await vscode.window.showErrorMessage(`Kavri ${release} could not be installed.`, show);
      if (answer === show) await vscode.env.openExternal(vscode.Uri.parse(url));
    } finally {
      updating = false;
    }
  }

  let lastBeat = Date.now();
  let lookAgain: NodeJS.Timeout | undefined;
  async function beat() {
    const slept = Date.now() - lastBeat > SLEPT_MS;
    lastBeat = Date.now();
    await look();
    checkAway();
    recorder.tick();
    void upload();
    // Without the last input, VS Code's signal is left over from before and must not be asked again this soon.
    if (slept && lastInput !== undefined) lookAgain = setTimeout(() => void beat(), LOOK_AGAIN_MS);
  }
  const heartbeat = setInterval(() => void beat(), HEARTBEAT_MS);

  const second = setInterval(() => {
    if (view.running) drawStatus();
  }, 1000);

  const recorder = new Recorder({
    context: recordable,
    save: saveEvent,
    newId: randomUUID,
    lastInput: () => lastInput,
    working: (at) => {
      tracker.working(at);
      checkAway();
    },
  });

  function contextChanged() {
    recorder.contextChanged();
    render();
  }

  extension.subscriptions.push(
    { dispose: () => clearInterval(heartbeat) },
    { dispose: () => clearTimeout(lookAgain) },
    { dispose: () => clearInterval(second) },
    vscode.window.registerWebviewViewProvider("kavri.sidebar", sidebar),
    vscode.window.onDidChangeWindowState(windowChanged),
    vscode.window.onDidChangeActiveTextEditor(contextChanged),
    vscode.window.onDidChangeActiveNotebookEditor(contextChanged),
    vscode.workspace.onDidChangeWorkspaceFolders(contextChanged),
    git.onDidChange(contextChanged),
    git.onDidCommit(({ root, commits }) => saveCommits(root, commits)),
    extension.secrets.onDidChange((change) => {
      if (change.key === TOKEN_KEY) void upload();
    }),
    vscode.workspace.onDidChangeConfiguration((change) => {
      if (!change.affectsConfiguration("kavri")) return;
      if (change.affectsConfiguration("kavri.trackingMode")) {
        if (readSettings().trackingMode === "manual") tracker.becameManual();
        else recorder.recordNow();
      }
      if (change.affectsConfiguration("kavri.serverUrl")) {
        loaded = undefined;
        keepTasks([]);
        void upload();
      }
      contextChanged();
    }),
    vscode.window.registerUriHandler({ handleUri: openLink }),
    vscode.commands.registerCommand("kavri.connect", connect),
    vscode.commands.registerCommand("kavri.openSignInPage", openSignInPage),
    vscode.commands.registerCommand("kavri.cancelSignIn", () => (stopSignIn = true)),
    vscode.commands.registerCommand("kavri.retry", retry),
    vscode.commands.registerCommand("kavri.update", update),
    vscode.commands.registerCommand("kavri.disconnect", () => extension.secrets.delete(TOKEN_KEY)),
    vscode.commands.registerCommand("kavri.retryRefused", async () => {
      await events.retryRefused();
      await marks.retryRefused();
      await upload();
    }),
    vscode.commands.registerCommand("kavri.showLog", () => log.show()),
    vscode.commands.registerCommand("kavri.showUpdate", () => vscode.env.openExternal(vscode.Uri.parse(ownUpdate()?.url ?? RELEASES))),
    vscode.commands.registerCommand("kavri.menu", showMenu),
    vscode.commands.registerCommand("kavri.startTimer", askAndStart),
    vscode.commands.registerCommand("kavri.stopTimer", () => tracker.running && stopTimer()),
    vscode.commands.registerCommand("kavri.addNote", addNote),
    vscode.commands.registerCommand("kavri.pause", pause),
    vscode.commands.registerCommand("kavri.resume", resume),
    vscode.commands.registerCommand("kavri.useAutomatic", () => setMode("automatic")),
    vscode.commands.registerCommand("kavri.useManual", () => setMode("manual")),
    vscode.commands.registerCommand("kavri.reviewToday", reviewToday),
    vscode.commands.registerCommand("kavri.openSettings", () => settingsPage.open()),
    vscode.commands.registerCommand("kavri.chooseSkippedRepos", chooseSkippedRepos),
    vscode.commands.registerCommand("kavri.changeServer", connect),
  );

  function windowChanged(state: vscode.WindowState) {
    log.debug(`Window ${state.focused ? "focused" : "not focused"}, ${state.active ? "active" : "idle"}`);
    // By the time the answer is there, the window may have changed again.
    void look().then(() => recorder.windowChanged(vscode.window.state));
    // Another window may have started a timer or paused.
    if (state.focused) {
      render();
      void upload();
    }
  }

  render();
  windowChanged(vscode.window.state);
  void upload();
  void offerToRemoveOld();
}

/** With both installed, the same work is recorded twice. */
async function offerToRemoveOld() {
  if (!vscode.extensions.getExtension(OLD_ID)) return;
  const remove = "Uninstall Tymora";
  const answer = await vscode.window.showWarningMessage("Tymora is now called Kavri, and both are installed. Uninstall the old one so your time is recorded once.", remove);
  if (answer === remove) await vscode.commands.executeCommand("workbench.extensions.uninstallExtension", OLD_ID);
}

function stateText({ mode, recording, pausedUntil }: View): string {
  if (mode === "manual") return "No timer";
  if (recording === "paused" && pausedUntil) return `Paused until ${timeOfDay.format(pausedUntil)}`;
  return { on: "Recording", paused: "Paused", skipped: "Not recorded here", nothing: "No repo open" }[recording];
}

function isWebAddress(value: string): boolean {
  return URL.canParse(value) && /^https?:$/.test(new URL(value).protocol);
}
