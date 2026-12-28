import * as vscode from "vscode";
import type { FromPage, ToSidebar } from "./messages.js";
import { page, pageOptions } from "./page.js";
import type { View } from "./view.js";

const body = `
<div class="switch" role="group" aria-label="How to track time">
  <button id="automatic">Automatic</button>
  <button id="manual">Manual</button>
</div>

<div id="problem" class="problem" hidden><span id="problem-text"></span> <button id="problem-fix" class="link"></button></div>

<section id="signing-in" hidden>
  <div>Sign in, in your browser. It has to show this code:</div>
  <div id="code" class="code" role="status"></div>
  <div class="row"><button id="sign-in-page">Open the page again</button><button id="sign-in-cancel" class="quiet">Cancel</button></div>
</section>

<section id="recording" hidden>
  <div class="state"><span id="recording-mark" class="mark activity"></span><span id="recording-state"></span></div>
  <div id="session">
    <div id="session-time" class="time"></div>
    <div id="session-name" class="name"></div>
    <div id="session-detail" class="muted"></div>
  </div>
  <div id="breaks" class="muted">This computer does not say when you last used it, so short breaks count as work.</div>
  <div class="row"><button id="start-other" class="quiet">Start a timer</button><button id="pause" class="quiet"></button></div>
</section>

<form id="start" hidden>
  <label for="label">What are you working on?</label>
  <input id="label" maxlength="500" autocomplete="off" required>
  <div id="branch" class="muted"></div>
  <label for="task" id="task-label">Task</label>
  <select id="task"></select>
  <button type="submit">Start timer</button>
</form>

<section id="running" hidden>
  <div class="state"><span class="mark timer"></span>Timer running</div>
  <div id="clock" class="time" role="timer"></div>
  <div id="running-name" class="name"></div>
  <div id="running-task"></div>
  <div id="running-detail" class="muted"></div>
  <button id="stop">Stop timer</button>
  <div id="takes-over" class="muted">Automatic recording takes over again when you stop.</div>
</section>

<section id="gap" hidden>
  <div id="gap-text"></div>
  <div class="row"><button id="gap-same" class="quiet">Same work</button><button id="gap-call" class="quiet">A call</button><button id="gap-other" class="quiet">Other…</button><button id="gap-leave" class="link">Leave out</button></div>
</section>

<form id="note">
  <input id="note-text" maxlength="2000" autocomplete="off" aria-label="Add a note to your day" placeholder="Add a note">
  <button type="submit" class="quiet">Add</button>
</form>
<div id="note-saved" class="muted" role="status"></div>

<section class="today">
  <h2><span>Today</span><span id="total"></span></h2>
  <div id="empty" class="muted"></div>
  <ul id="lines"></ul>
</section>
<button id="review" class="quiet wide">Review today</button>
<div id="update" class="muted" hidden><span id="update-text"></span> <button id="update-show" class="link"></button></div>`;

export class Sidebar implements vscode.WebviewViewProvider {
  readonly #extensionUri: vscode.Uri;
  readonly #receive: (message: FromPage) => void;
  #webview: vscode.Webview | undefined;
  #view: View | undefined;

  constructor(extensionUri: vscode.Uri, receive: (message: FromPage) => void) {
    this.#extensionUri = extensionUri;
    this.#receive = receive;
  }

  resolveWebviewView(view: vscode.WebviewView) {
    const { webview } = view;
    this.#webview = webview;
    webview.options = pageOptions(this.#extensionUri);
    webview.onDidReceiveMessage((message: FromPage) => {
      if (message.type === "ready") this.#send();
      else this.#receive(message);
    });
    view.onDidDispose(() => (this.#webview = undefined));
    webview.html = page(webview, this.#extensionUri, "sidebar", body);
  }

  show(view: View) {
    this.#view = view;
    this.#send();
  }

  #send() {
    if (this.#view) void this.#webview?.postMessage({ type: "view", view: this.#view } satisfies ToSidebar);
  }
}
