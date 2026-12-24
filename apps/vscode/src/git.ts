import { basename } from "node:path";
import * as vscode from "vscode";
import type { RepoInfo } from "./context.js";

/** The parts of VS Code's built-in git extension API that are used here. */
interface GitRepository {
  readonly rootUri: vscode.Uri;
  readonly state: {
    readonly HEAD: { readonly name?: string } | undefined;
    readonly remotes: readonly { readonly name: string; readonly fetchUrl?: string; readonly pushUrl?: string }[];
    readonly onDidChange: vscode.Event<void>;
  };
}

interface GitApi {
  readonly state: "uninitialized" | "initialized";
  readonly onDidChangeState: vscode.Event<string>;
  readonly repositories: readonly GitRepository[];
  readonly onDidOpenRepository: vscode.Event<GitRepository>;
  readonly onDidCloseRepository: vscode.Event<GitRepository>;
  getRepository(uri: vscode.Uri): GitRepository | null;
}

/** How long to wait for git before using folder names instead. */
const GIVE_UP_MS = 30_000;
/** How long a newly opened repo may take to load its branch and remotes. */
const LOADING_MS = 5_000;

export class Git implements vscode.Disposable {
  readonly #changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.#changed.event;
  readonly #disposables: vscode.Disposable[] = [this.#changed];
  readonly #repos = new Map<GitRepository, { openedAt: number; listener: vscode.Disposable }>();
  #api: GitApi | undefined;
  #settled = false;

  constructor() {
    // The git extension appears later if the user trusts the workspace or enables it.
    this.#disposables.push(vscode.extensions.onDidChange(() => void this.#connect()));
    const timer = setTimeout(() => this.#settle(), GIVE_UP_MS);
    this.#disposables.push({ dispose: () => clearTimeout(timer) });
    void this.#connect();
  }

  /** "loading" means the answer is not known yet, so nothing should be recorded from it. */
  repoFor(uri: vscode.Uri): RepoInfo | "loading" | undefined {
    const repo = this.#api?.getRepository(uri);
    if (!repo) return this.#settled || this.#api?.state === "initialized" ? undefined : "loading";
    // A repo is listed just before its branch and remotes are read.
    const openedAt = this.#repos.get(repo)?.openedAt ?? Date.now();
    if (!repo.state.HEAD && Date.now() - openedAt < LOADING_MS) return "loading";
    return {
      folder: basename(repo.rootUri.path),
      branch: repo.state.HEAD?.name,
      remotes: repo.state.remotes.map((remote) => ({ name: remote.name, url: remote.fetchUrl ?? remote.pushUrl })),
    };
  }

  dispose() {
    for (const item of this.#disposables) item.dispose();
    for (const { listener } of this.#repos.values()) listener.dispose();
  }

  async #connect() {
    if (this.#api) return;
    try {
      const extension = vscode.extensions.getExtension<{ getAPI(version: 1): GitApi }>("vscode.git");
      const api = (await extension?.activate())?.getAPI(1);
      if (this.#api) return;
      if (!api) return this.#settle();
      this.#api = api;
      api.repositories.forEach((repo) => this.#watch(repo));
      this.#disposables.push(
        api.onDidChangeState(() => this.#changed.fire()),
        api.onDidOpenRepository((repo) => {
          this.#watch(repo);
          this.#changed.fire();
        }),
        api.onDidCloseRepository((repo) => {
          this.#repos.get(repo)?.listener.dispose();
          this.#repos.delete(repo);
          this.#changed.fire();
        }),
      );
      this.#changed.fire();
    } catch {
      // Git is turned off or not installed. Folder names are used instead.
      this.#settle();
    }
  }

  #watch(repo: GitRepository) {
    if (this.#repos.has(repo)) return;
    this.#repos.set(repo, { openedAt: Date.now(), listener: repo.state.onDidChange(() => this.#changed.fire()) });
  }

  #settle() {
    if (this.#settled) return;
    this.#settled = true;
    this.#changed.fire();
  }
}
