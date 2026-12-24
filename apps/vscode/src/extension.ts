import { checkConnection, DiskQueue, loadReview, sendEvents, sendMarks, type Connection } from "@tymora/client";
import {
  dayRange,
  folderContext,
  formatDuration,
  repoContext,
  shortKey,
  uploadQueue,
  type NewEvent,
  type NewMark,
  type Range,
  type Review,
  type Timer,
  type WorkContext,
} from "@tymora/core";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import * as vscode from "vscode";
import { Git } from "./git.js";
import { PAGE_COMMANDS, type FromPage } from "./messages.js";
import { HEARTBEAT_MS, Recorder } from "./recorder.js";
import { readSettings, saveSetting, serverUrl } from "./settings.js";
import { SettingsPage } from "./settings-page.js";
import { SharedState } from "./shared-state.js";
import { Sidebar } from "./sidebar.js";
import { Tracker } from "./tracker.js";
import { clock, contextFrom, dayView, nameOf, statusLabel, type Mode, type Problem, type View } from "./view.js";

const TOKEN_KEY = "deviceToken";
const timeOfDay = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export async function activate(extension: vscode.ExtensionContext) {
  const log = vscode.window.createOutputChannel("Tymora", { log: true });
  const status = vscode.window.createStatusBarItem("tymora.status", vscode.StatusBarAlignment.Right, 100);
  status.name = "Tymora";
  status.command = "tymora.menu";
  // A higher number sits further left, so this is right beside the time.
  const stopItem = vscode.window.createStatusBarItem("tymora.stop", vscode.StatusBarAlignment.Right, 100.1);
  stopItem.name = "Tymora: Stop Timer";
  stopItem.text = "$(debug-stop) Stop";
  stopItem.tooltip = "Stop the timer";
  stopItem.command = "tymora.stopTimer";

  const folder = extension.globalStorageUri.fsPath;
  const events = new DiskQueue<NewEvent>(folder);
  const marks = new DiskQueue<NewMark>(join(folder, "marks"));
  const tracker = new Tracker({ state: new SharedState(join(folder, "state.json")), save: saveMark, newId: randomUUID });
  const git = new Git();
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
  extension.subscriptions.push(log, status, stopItem, git, settingsPage);
  await events.open();
  await marks.open();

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
    tracker.endSession();
    return undefined;
  }

  const isSkipped = (context: WorkContext) => readSettings().skipRepos.includes(context.key);

  // --- Saving and uploading

  let uploading: Promise<void> | undefined;
  let uploadAgain = false;
  let problem: Problem | undefined;
  let refusedCount = 0;
  let waitingCount = 0;
  /** Marks being written to disk, and how many there have been, to tell if an answer is out of date. */
  let savingMarks = 0;
  let markCount = 0;
  let loaded: { day: Range; review: Review } | undefined;
  /** Start of a timer the server has not confirmed yet. */
  let unconfirmed: number | undefined;

  function saveEvent(event: NewEvent) {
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

  function cannotSave(error: unknown) {
    log.error("Could not save on this computer", error instanceof Error ? error.message : "");
    problem = {
      icon: "error",
      text: "Tymora cannot save on this computer.",
      fix: { title: "Show log", command: "tymora.showLog" },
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
    problem = token
      ? await exchange({ url: serverUrl(), token })
      : {
          icon: "plug",
          text: "Not connected to a server yet. Time is kept on this computer.",
          fix: { title: "Connect", command: "tymora.connect" },
        };
    if (problem?.text !== before) {
      if (problem) log.warn(problem.text);
      else log.info("Uploading again");
    }
    const [event, mark] = await Promise.all([events.counts(), marks.counts()]);
    waitingCount = event.waiting + mark.waiting;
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
        `Tymora's server refused ${refused} record(s). They are kept on this computer. After updating the server, run "Tymora: Retry Refused Activity".`,
      );
    }
    const failed = results.find((result) => result.status !== "done");
    if (failed) return problemFrom(failed);

    const asked = markCount;
    const day = dayRange(new Date());
    const review = await loadReview(connection, day.start, day.end);
    if ("status" in review) return problemFrom(review);
    loaded = { day, review };
    // A mark made since then is not in the answer, so what this device knows is newer.
    if (savingMarks === 0 && markCount === asked && (await marks.counts()).waiting === 0) {
      const running = review.running.find((timer) => timer.actor.type === "person");
      tracker.sync(running);
      if (unconfirmed !== undefined && running?.start !== unconfirmed) {
        void vscode.window.showWarningMessage(
          "Tymora's server is not using the timer you started. Check that this computer's clock is right.",
        );
      }
      unconfirmed = undefined;
    }
    return undefined;
  }

  function problemFrom(result: { status: string; message?: string }): Problem {
    if (result.status === "unauthorized") {
      return {
        icon: "warning",
        text: "The server did not accept the device token. Time is kept on this computer.",
        fix: { title: "Enter a new token", command: "tymora.connect" },
      };
    }
    return {
      icon: "cloud-offline",
      text: `${result.message ?? "Could not reach the server"}. Time is kept on this computer.`,
      fix: { title: "Show log", command: "tymora.showLog" },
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
    const { busyUntil: _, ...today } = dayView(loaded?.day.start === day.start ? loaded.review : undefined, day, now);
    return {
      mode,
      paused,
      problem,
      recording: paused ? "paused" : !context ? "nothing" : isSkipped(context) ? "skipped" : "on",
      running: running && { context: running.context, start: running.start },
      here: fillLabel ? context : undefined,
      ...today,
    };
  }

  function render() {
    view = buildView();
    sidebar.show(view);
    settingsPage.update();
    for (const [key, value] of [["mode", view.mode], ["paused", view.paused], ["running", !!view.running]] as const) {
      void vscode.commands.executeCommand("setContext", `tymora.${key}`, value);
    }
    const kept = `${waitingCount} waiting to upload${refusedCount ? `, ${refusedCount} refused` : ""}. Nothing is lost.`;
    status.tooltip = [
      view.running ? `Timer: ${nameOf(view.running.context)}` : stateText(view),
      problem ? `${problem.text} ${kept}` : refusedCount ? kept : "Everything is uploaded.",
    ].join("\n");
    status.accessibilityInformation = { label: `Tymora, ${view.running ? "timer running" : stateText(view)}`, role: "button" };
    if (view.running) stopItem.show();
    else stopItem.hide();
    drawStatus();
    status.show();
  }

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

  function startTimer(context: WorkContext, at?: number) {
    unconfirmed = tracker.start(context, at);
    render();
  }

  function stopTimer(at?: number) {
    unconfirmed = undefined;
    tracker.stop(at);
    render();
  }

  async function askAndStart() {
    const here = readSettings().fillLabel ? currentContext() : undefined;
    const text = await vscode.window.showInputBox({
      title: "What are you working on?",
      value: here ? shortKey(here.key) : "",
      prompt: here
        ? `Filled in from the open repo${here.branch ? `, on branch ${here.branch}` : ""}. Type over it for other work.`
        : "Such as a repo, a client, or a call.",
      validateInput: (value) =>
        !value.trim() ? "Enter a label" : value.trim().length > 500 ? "Use 500 characters at most" : undefined,
    });
    const context = text === undefined ? undefined : contextFrom(text, here);
    if (context) startTimer(context);
  }

  async function addNote() {
    const text = await vscode.window.showInputBox({
      title: "Add a note to your day",
      validateInput: (value) => (value.trim().length > 2000 ? "Use 2000 characters at most" : undefined),
    });
    if (!text?.trim()) return;
    tracker.note(text.trim());
    vscode.window.setStatusBarMessage("Tymora: note added", 3000);
  }

  /** Runs before this moment counts as work, so it still knows when the person left. */
  function checkAway(personIsBack: boolean) {
    const { trackingMode, whenAway } = readSettings();
    const left = tracker.awaySince();
    const timer = tracker.running;
    if (trackingMode !== "manual" || whenAway === "keep" || left === undefined || !timer) return;
    if (whenAway === "stop") void stopAway(timer, left);
    else if (personIsBack) void askAboutAway(timer, left, Date.now());
  }

  async function stopAway(timer: Timer, left: number) {
    stopTimer(left);
    const keep = "Keep the time";
    const answer = await vscode.window.showInformationMessage(
      `Stopped the timer for ${nameOf(timer.context)} at ${timeOfDay.format(left)}, when you were last in VS Code.`,
      keep,
    );
    if (answer === keep && !tracker.running) startTimer(timer.context, left);
  }

  async function askAboutAway(timer: Timer, left: number, back: number) {
    const stop = `Stop at ${timeOfDay.format(left)}`;
    const leaveOut = "Leave out the break";
    const answer = await vscode.window.showInformationMessage(
      `You were away from VS Code for ${formatDuration(back - left)} while the timer for ${nameOf(timer.context)} ran.`,
      "Keep the time",
      stop,
      leaveOut,
    );
    // The timer may have been stopped or changed before the answer.
    if (tracker.running?.start !== timer.start) return;
    if (answer === stop || answer === leaveOut) stopTimer(left);
    if (answer === leaveOut) startTimer(timer.context, back);
  }

  /** Runs after an upload, so time recorded on another device is known first. */
  function remind() {
    const { trackingMode, remindAfterMinutes } = readSettings();
    const { focused, active } = vscode.window.state;
    const context = currentContext();
    if (trackingMode !== "manual" || !focused || !active || !context || isSkipped(context)) return;
    const busyUntil = dayView(loaded?.review, dayRange(new Date()), Date.now()).busyUntil;
    const since = tracker.untimedSince(remindAfterMinutes, busyUntil);
    if (since !== undefined) void offerTimer(context, since);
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

  function pause() {
    recorder.recordNow();
    tracker.pause();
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
        ? { label: "$(debug-stop) Stop timer", description: statusLabel(view.running.context), command: "tymora.stopTimer" }
        : { label: "$(play) Start a timer", description: view.here ? statusLabel(view.here) : "", command: "tymora.startTimer" },
      ...(view.running ? [{ label: "$(play) Start another timer", description: "Stops this one", command: "tymora.startTimer" }] : []),
      { label: "$(note) Add a note", command: "tymora.addNote" },
      ...(automatic
        ? [
            view.paused
              ? { label: "$(debug-continue) Resume recording", command: "tymora.resume" }
              : { label: "$(debug-pause) Pause recording", command: "tymora.pause" },
          ]
        : []),
      automatic
        ? { label: "$(arrow-swap) Switch this device to manual", description: "Now automatic", command: "tymora.useManual" }
        : { label: "$(arrow-swap) Switch this device to automatic", description: "Now manual", command: "tymora.useAutomatic" },
      {
        label: "$(checklist) Review today",
        description: view.toReview ? `${view.toReview} waiting` : "",
        command: "tymora.reviewToday",
      },
      { label: "$(gear) Device settings", command: "tymora.openSettings" },
    ];
    const choice = await vscode.window.showQuickPick(choices, {
      title: "Tymora",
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
        if (typeof key === "string" && key) startTimer({ key, ...(typeof branch === "string" && branch ? { branch } : {}) });
        return;
      }
      case "note":
        if (typeof message.text === "string" && message.text.trim()) tracker.note(message.text.trim().slice(0, 2000));
        return;
      case "mode":
        void setMode(message.mode === "manual" ? "manual" : "automatic");
        return;
      case "set":
        if (message.key === "remindAfterMinutes" && typeof message.value === "number") void saveSetting(message.key, message.value);
        if (message.key === "whenAway" && (message.value === "ask" || message.value === "keep" || message.value === "stop")) {
          void saveSetting(message.key, message.value);
        }
        if ((message.key === "fillLabel" || message.key === "showTime") && typeof message.value === "boolean") {
          void saveSetting(message.key, message.value);
        }
    }
  }

  async function chooseSkippedRepos() {
    const { skipRepos } = readSettings();
    const here = currentContext();
    // Timers can have any label, so only recorded activity is sure to be a repo.
    const recent = loaded ? loaded.review.drafts.filter((draft) => draft.source === "activity" && draft.actor.type === "person") : [];
    const repos = [...new Set([...(here ? [here.key] : []), ...skipRepos, ...recent.map((draft) => draft.context.key)])];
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

  async function changeServer() {
    const url = (
      await vscode.window.showInputBox({
        title: "Address of your Tymora server",
        value: serverUrl(),
        prompt: "The device token is sent here, so use HTTPS or a VPN unless the server is on this computer.",
        ignoreFocusOut: true,
        validateInput: (value) => (isWebAddress(value.trim()) ? undefined : "Enter a web address, such as https://tymora.example.com"),
      })
    )?.trim();
    if (!url || url === serverUrl()) return;
    // A token belongs to one server, so it must not be sent to the new one.
    await extension.secrets.delete(TOKEN_KEY);
    await vscode.workspace.getConfiguration("tymora").update("serverUrl", url, vscode.ConfigurationTarget.Global);
    await connect();
  }

  async function reviewToday() {
    const url = serverUrl();
    if (isWebAddress(url)) await vscode.env.openExternal(vscode.Uri.parse(url, true));
    else void vscode.window.showErrorMessage(`"${url}" is not a web address. Change it in the device settings.`);
  }

  // --- Commands

  async function connect() {
    const url = serverUrl();
    const token = (
      await vscode.window.showInputBox({
        title: "Connect to Tymora",
        prompt: `Device token for ${url}. Make one with "docker compose run --rm tymora device add <name>".`,
        password: true,
        ignoreFocusOut: true,
      })
    )?.trim();
    if (!token) return;

    const check = await checkConnection({ url, token });
    if (check.status === "unauthorized") {
      void vscode.window.showErrorMessage(`${url} did not accept that token. It may be mistyped or revoked.`);
      return;
    }
    await extension.secrets.store(TOKEN_KEY, token);
    void upload();
    if (check.status === "ok") void vscode.window.showInformationMessage(`Tymora is connected to ${url}.`);
    else {
      void vscode.window.showWarningMessage(
        `Token saved, but not checked: ${check.message}. Time is kept on this computer until ${url} answers.`,
      );
    }
  }

  const heartbeat = setInterval(() => {
    checkAway(false);
    recorder.tick();
    void upload();
  }, HEARTBEAT_MS);

  const second = setInterval(() => {
    if (view.running) drawStatus();
  }, 1000);

  const recorder = new Recorder({
    context: recordable,
    save: saveEvent,
    newId: randomUUID,
    working: () => {
      checkAway(true);
      tracker.working();
    },
  });

  function contextChanged() {
    recorder.contextChanged();
    render();
  }

  extension.subscriptions.push(
    { dispose: () => clearInterval(heartbeat) },
    { dispose: () => clearInterval(second) },
    vscode.window.registerWebviewViewProvider("tymora.sidebar", sidebar),
    vscode.window.onDidChangeWindowState(windowChanged),
    vscode.window.onDidChangeActiveTextEditor(contextChanged),
    vscode.window.onDidChangeActiveNotebookEditor(contextChanged),
    vscode.workspace.onDidChangeWorkspaceFolders(contextChanged),
    git.onDidChange(contextChanged),
    extension.secrets.onDidChange((change) => {
      if (change.key === TOKEN_KEY) void upload();
    }),
    vscode.workspace.onDidChangeConfiguration((change) => {
      if (!change.affectsConfiguration("tymora")) return;
      if (change.affectsConfiguration("tymora.trackingMode")) {
        if (readSettings().trackingMode === "manual") tracker.becameManual();
        else recorder.recordNow();
      }
      if (change.affectsConfiguration("tymora.serverUrl")) {
        loaded = undefined;
        void upload();
      }
      contextChanged();
    }),
    vscode.commands.registerCommand("tymora.connect", connect),
    vscode.commands.registerCommand("tymora.disconnect", () => extension.secrets.delete(TOKEN_KEY)),
    vscode.commands.registerCommand("tymora.retryRefused", async () => {
      await events.retryRefused();
      await marks.retryRefused();
      await upload();
    }),
    vscode.commands.registerCommand("tymora.showLog", () => log.show()),
    vscode.commands.registerCommand("tymora.menu", showMenu),
    vscode.commands.registerCommand("tymora.startTimer", askAndStart),
    vscode.commands.registerCommand("tymora.stopTimer", () => tracker.running && stopTimer()),
    vscode.commands.registerCommand("tymora.addNote", addNote),
    vscode.commands.registerCommand("tymora.pause", pause),
    vscode.commands.registerCommand("tymora.resume", resume),
    vscode.commands.registerCommand("tymora.useAutomatic", () => setMode("automatic")),
    vscode.commands.registerCommand("tymora.useManual", () => setMode("manual")),
    vscode.commands.registerCommand("tymora.reviewToday", reviewToday),
    vscode.commands.registerCommand("tymora.openSettings", () => settingsPage.open()),
    vscode.commands.registerCommand("tymora.chooseSkippedRepos", chooseSkippedRepos),
    vscode.commands.registerCommand("tymora.changeServer", changeServer),
  );

  function windowChanged(state: vscode.WindowState) {
    log.debug(`Window ${state.focused ? "focused" : "not focused"}, ${state.active ? "active" : "idle"}`);
    recorder.windowChanged(state);
    // Another window may have started a timer or paused.
    if (state.focused) {
      render();
      void upload();
    }
  }

  render();
  windowChanged(vscode.window.state);
  void upload();
}

function stateText({ mode, recording }: View): string {
  if (mode === "manual") return "No timer";
  return { on: "Recording", paused: "Paused", skipped: "Not recorded here", nothing: "No repo open" }[recording];
}

function isWebAddress(value: string): boolean {
  return URL.canParse(value) && /^https?:$/.test(new URL(value).protocol);
}
