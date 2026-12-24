import { firstCommit } from "@kavri/client";
import type { RepoInfo } from "@kavri/core";
import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import * as vscode from "vscode";
import { emailIn, ownCommits, type LoggedCommit, type OwnCommit } from "./commits.js";

/** The parts of VS Code's built-in git extension API that are used here. */
interface GitRepository {
  readonly rootUri: vscode.Uri;
  readonly state: {
    readonly HEAD: { readonly name?: string; readonly commit?: string } | undefined;
    readonly remotes: readonly { readonly name: string; readonly fetchUrl?: string; readonly pushUrl?: string }[];
    readonly onDidChange: vscode.Event<void>;
  };
  log(options: { maxEntries: number }): Promise<LoggedCommit[]>;
}

interface Watched {
  openedAt: number;
  /** The commit that was checked out when it was last looked at. */
  head?: string | undefined;
  /** Asked for once, or again at a new commit if there was no answer. */
  first?: { head: string; id: Promise<string | undefined> };
  listener: vscode.Disposable;
}

interface GitApi {
  readonly state: "uninitialized" | "initialized";
  readonly git: { readonly path: string };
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
/** More commits than this between two looks came from somewhere else. */
const LOOK_BACK = 50;
const run = promisify(execFile);

export class Git implements vscode.Disposable {
  readonly #changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.#changed.event;
  readonly #committed = new vscode.EventEmitter<{ root: vscode.Uri; commits: OwnCommit[] }>();
  /** The person made commits while the repo was open here. The same one can be told of more than once. */
  readonly onDidCommit = this.#committed.event;
  readonly #disposables: vscode.Disposable[] = [this.#changed, this.#committed];
  readonly #repos = new Map<GitRepository, Watched>();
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

  /** The ID of the commit the repo started from. */
  async firstCommit(uri: vscode.Uri): Promise<string | undefined> {
    const repo = this.#api?.getRepository(uri);
    const watched = repo && this.#repos.get(repo);
    const head = repo?.state.HEAD?.commit;
    if (!watched || !head) return undefined;
    if (watched.first && (watched.first.head === head || (await watched.first.id))) return watched.first.id;
    watched.first = { head, id: firstCommit(this.#api!.git.path, repo.rootUri.fsPath) };
    return watched.first.id;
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
    const listener = repo.state.onDidChange(() => {
      this.#changed.fire();
      void this.#lookForCommits(repo);
    });
    this.#repos.set(repo, { openedAt: Date.now(), head: repo.state.HEAD?.commit, listener });
  }

  async #lookForCommits(repo: GitRepository) {
    const watched = this.#repos.get(repo);
    const head = repo.state.HEAD?.commit;
    if (!watched || !head || watched.head === head) return;
    watched.head = head;
    try {
      const root = repo.rootUri.fsPath;
      // Asking git itself finds the right address, wherever it is set.
      const { stdout } = await run(this.#api!.git.path, ["var", "GIT_AUTHOR_IDENT"], { cwd: root, timeout: 5_000 });
      const email = emailIn(stdout);
      if (!email) return;
      const commits = ownCommits(await repo.log({ maxEntries: LOOK_BACK }), email, watched.openedAt);
      if (commits.length > 0) this.#committed.fire({ root: repo.rootUri, commits });
    } catch {
      // Git does not know who this is, or the repo just closed. Commits only add detail, so nothing is lost.
    }
  }

  #settle() {
    if (this.#settled) return;
    this.#settled = true;
    this.#changed.fire();
  }
}
