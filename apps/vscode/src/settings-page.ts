import * as vscode from "vscode";
import type { FromPage, ToSettings } from "./messages.js";
import { page, pageOptions } from "./page.js";

const row = (id: string, title: string, hint: string, control: string) =>
  `<div class="setting"><div><label for="${id}">${title}</label><div class="muted" id="${id}-hint">${hint}</div></div>${control}</div>`;
const choice = (id: string, options: [string, string][]) =>
  `<select id="${id}" aria-describedby="${id}-hint">${options.map(([value, text]) => `<option value="${value}">${text}</option>`).join("")}</select>`;
const check = (id: string) => `<input type="checkbox" id="${id}" aria-describedby="${id}-hint">`;
const mode = (value: string, title: string, hint: string) =>
  `<label class="card"><input type="radio" name="mode" value="${value}"><span><strong>${title}</strong><span>${hint}</span></span></label>`;

const body = `
<main>
<h1>This device</h1>
<p class="muted">These settings apply to VS Code on this computer. Your other devices keep their own.</p>

<fieldset><legend>How to track time</legend><div class="cards">
${mode("automatic", "Automatic", "Records while you work in VS Code. You can still start a timer for calls and other work.")}
${mode("manual", "Manual", "Records only while a timer you started is running.")}
</div></fieldset>

<section id="automatic-settings" hidden><h2>Automatic recording</h2>
${row("skip", "Skip these repos", "", '<button id="skip" class="quiet" aria-describedby="skip-hint">Choose repos</button>')}
</section>

<section id="manual-settings" hidden><h2>Manual timers</h2>
${row(
  "remindAfterMinutes",
  "Remind me to start one",
  "When I have been working in VS Code with no timer",
  choice("remindAfterMinutes", [["5", "After 5 minutes"], ["10", "After 10 minutes"], ["30", "After 30 minutes"], ["0", "Never"]]),
)}
${row(
  "whenAway",
  "If I am away while a timer runs",
  "After 15 minutes away from the computer, or the idle time you chose in the web app",
  choice("whenAway", [["ask", "Ask me when I am back"], ["keep", "Keep the time"], ["stop", "Stop the timer when I left"]]),
)}
</section>

<section><h2>Timers and status bar</h2>
${row("fillLabel", "Fill in the open repo", "You can change the label before you start a timer", check("fillLabel"))}
${row("showTime", "Show the time in the status bar", "Turn this off to keep only the icon", check("showTime"))}
</section>

<section><h2>Commits</h2>
${row("recordCommits", "Show my commits beside my time", "Sends the first line of each commit you make while recording is on. A commit never counts as time", check("recordCommits"))}
</section>

<section><h2>Connection</h2>
<div class="setting"><div><div id="server"></div><div class="muted" id="server-state"></div></div>
<div class="row"><button id="connect" class="quiet">Sign in</button><button id="disconnect" class="quiet">Disconnect</button></div></div>
<div class="setting"><div><div>What is sent</div><div class="muted">The time, repo, and branch, the first line of your commits if you allow it, and any timers, tasks, and notes you add. Also when you leave the computer and come back near recorded time, when and why recording stopped, the ID of a repo's first commit, and this computer's name when you sign in. Never code, file names, or paths.</div></div>
<button id="log" class="quiet">Show log</button></div>
</section>
</main>`;

/** One tab, however often it is opened. */
export class SettingsPage implements vscode.Disposable {
  readonly #extensionUri: vscode.Uri;
  readonly #receive: (message: FromPage) => void;
  readonly #read: () => Omit<ToSettings, "type">;
  #panel: vscode.WebviewPanel | undefined;

  constructor(extensionUri: vscode.Uri, read: () => Omit<ToSettings, "type">, receive: (message: FromPage) => void) {
    this.#extensionUri = extensionUri;
    this.#read = read;
    this.#receive = receive;
  }

  open() {
    if (this.#panel) return this.#panel.reveal();
    const panel = vscode.window.createWebviewPanel(
      "kavri.settings",
      "Kavri: This device",
      vscode.ViewColumn.Active,
      pageOptions(this.#extensionUri),
    );
    this.#panel = panel;
    panel.iconPath = vscode.Uri.joinPath(this.#extensionUri, "media", "tab.svg");
    panel.webview.onDidReceiveMessage((message: FromPage) => {
      if (message.type === "ready") this.update();
      else this.#receive(message);
    });
    panel.onDidDispose(() => (this.#panel = undefined));
    panel.webview.html = page(panel.webview, this.#extensionUri, "settings", body);
  }

  update() {
    void this.#panel?.webview.postMessage({ type: "settings", ...this.#read() } satisfies ToSettings);
  }

  dispose() {
    this.#panel?.dispose();
  }
}
