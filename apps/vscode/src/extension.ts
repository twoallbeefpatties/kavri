import { uploadQueue, type NewEvent, type UploadResult, type WorkContext } from "@tymora/core";
import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import { folderContext, repoContext } from "./context.js";
import { DiskQueue } from "./disk-queue.js";
import { Git } from "./git.js";
import { HEARTBEAT_MS, Recorder } from "./recorder.js";
import { checkConnection, sendEvents } from "./server.js";

const TOKEN_KEY = "deviceToken";

export async function activate(extension: vscode.ExtensionContext) {
  const log = vscode.window.createOutputChannel("Tymora", { log: true });
  const status = vscode.window.createStatusBarItem("tymora.status", vscode.StatusBarAlignment.Right);
  status.name = "Tymora";
  const queue = new DiskQueue(extension.globalStorageUri.fsPath);
  const git = new Git();
  extension.subscriptions.push(log, status, git);
  await queue.open();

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

  // --- Saving and uploading

  let uploading: Promise<void> | undefined;
  let lastProblem = "";

  function save(event: NewEvent) {
    log.debug(`Recorded ${event.context.key} ${event.context.branch ?? ""}`);
    queue.add(event).then(upload, (error: unknown) => {
      log.error("Could not save activity on this computer", error instanceof Error ? error.message : "");
      show("$(error) Tymora", "Tymora cannot save activity on this computer. Click to see the log.", "tymora.showLog");
    });
  }

  function upload(): Promise<void> {
    uploading ??= runUpload()
      .catch((error: unknown) => log.error("Upload stopped", error instanceof Error ? error.message : ""))
      .finally(() => (uploading = undefined));
    return uploading;
  }

  async function runUpload() {
    const token = await extension.secrets.get(TOKEN_KEY);
    const result: UploadResult | undefined = token
      ? await uploadQueue(queue, (events) => sendEvents({ url: serverUrl(), token }, events))
      : undefined;
    if (result?.saved) log.debug(`Uploaded ${result.saved}`);
    if (result?.refused) {
      log.warn(`The server refused ${result.refused}. They are kept on this computer.`);
      void vscode.window.showWarningMessage(
        `Tymora's server refused ${result.refused} activity record(s). They are kept on this computer. After updating the server, run "Tymora: Retry Refused Activity".`,
      );
    }

    const problem = result?.message ?? "";
    if (problem !== lastProblem) {
      if (problem) log.warn(problem);
      else log.info("Uploading again");
    }
    lastProblem = problem;

    const { waiting, refused } = await queue.counts();
    const kept = `${waiting} waiting to upload${refused ? `, ${refused} refused` : ""}. Nothing is lost.`;
    if (!result) show("$(plug) Tymora", `Not connected. ${kept} Click to connect.`, "tymora.connect");
    else if (result.status === "unauthorized") {
      show("$(warning) Tymora", `The device token was not accepted. ${kept} Click to enter a new one.`, "tymora.connect");
    } else if (result.status === "unavailable") {
      show("$(cloud-offline) Tymora", `${problem}. ${kept}`, "tymora.showLog");
    } else {
      show("$(watch) Tymora", refused ? `Recording. ${kept}` : "Recording. Everything is uploaded.", "tymora.showLog");
    }
  }

  function show(text: string, tooltip: string, command: string) {
    status.text = text;
    status.tooltip = tooltip;
    status.command = command;
    status.show();
  }

  // --- Commands

  async function connect() {
    const url = serverUrl();
    const token = (
      await vscode.window.showInputBox({
        title: "Connect to Tymora",
        prompt: `Device token for ${url}. Make one with "npm run server -- device add <name>".`,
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
        `Token saved, but not checked: ${check.message}. Activity is kept on this computer until ${url} answers.`,
      );
    }
  }

  const heartbeat = setInterval(() => {
    recorder.tick();
    void upload();
  }, HEARTBEAT_MS);

  const recorder = new Recorder({ context: currentContext, save, newId: randomUUID });

  extension.subscriptions.push(
    { dispose: () => clearInterval(heartbeat) },
    vscode.window.onDidChangeWindowState(windowChanged),
    vscode.window.onDidChangeActiveTextEditor(() => recorder.contextChanged()),
    vscode.window.onDidChangeActiveNotebookEditor(() => recorder.contextChanged()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => recorder.contextChanged()),
    git.onDidChange(() => recorder.contextChanged()),
    extension.secrets.onDidChange((change) => {
      if (change.key === TOKEN_KEY) void upload();
    }),
    vscode.workspace.onDidChangeConfiguration((change) => {
      if (change.affectsConfiguration("tymora.serverUrl")) void upload();
    }),
    vscode.commands.registerCommand("tymora.connect", connect),
    vscode.commands.registerCommand("tymora.disconnect", () => extension.secrets.delete(TOKEN_KEY)),
    vscode.commands.registerCommand("tymora.retryRefused", async () => {
      await queue.retryRefused();
      await upload();
    }),
    vscode.commands.registerCommand("tymora.showLog", () => log.show()),
  );

  function windowChanged(state: vscode.WindowState) {
    log.debug(`Window ${state.focused ? "focused" : "not focused"}, ${state.active ? "active" : "idle"}`);
    recorder.windowChanged(state);
  }

  windowChanged(vscode.window.state);
  void upload();
}

function serverUrl(): string {
  return vscode.workspace.getConfiguration("tymora").get<string>("serverUrl", "").trim();
}
