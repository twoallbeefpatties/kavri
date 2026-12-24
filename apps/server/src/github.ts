import { parseIssue } from "@kavri/core";

/** Asks GitHub for a path, with a person's token. */
export type AskGitHub = (path: string, token: string) => Promise<{ code: number; body: any }>;

export interface MergedPull {
  /** Such as `owner/repo#12`. */
  issue: string;
  /** Its repo, as time is recorded under it. */
  key: string;
  at: number;
  title: string;
}

const TIMEOUT_MS = 10_000;
const FRESH_MS = 5 * 60_000;
const MOST = 50;

/** Never says more than this, so nothing about a token or a private repo ends up in a message or a log. */
export class GitHubError extends Error {
  constructor(readonly why: "token" | "failed" | "missing") {
    super(
      {
        token: "GitHub did not accept that token. It may be mistyped, or have ended.",
        failed: "GitHub did not answer as expected. Try again in a while.",
        missing: "GitHub has no such issue, or your token cannot see it.",
      }[why],
    );
  }
}

/** The address is fixed, and redirects are refused, so a token only ever goes to GitHub. */
export const askGitHub: AskGitHub = async (path, token) => {
  const response = await fetch(new URL(path, "https://api.github.com"), {
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "user-agent": "Kavri", "x-github-api-version": "2022-11-28" },
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { code: response.status, body: await response.json() };
};

/** What GitHub knows, for one person at a time and with their own token. Kept in memory for a few minutes only. */
export class GitHub {
  readonly #ask: AskGitHub;
  readonly #kept = new Map<string, { at: number; pulls: Promise<MergedPull[]> }>();

  constructor(ask: AskGitHub = askGitHub) {
    this.#ask = ask;
  }

  async #get(path: string, token: string): Promise<any> {
    let answer: { code: number; body: any };
    try {
      answer = await this.#ask(path, token);
    } catch {
      // The original error can repeat the request, and the request holds the token.
      throw new GitHubError("failed");
    }
    if (answer.code === 401) throw new GitHubError("token");
    if (answer.code === 404 || answer.code === 410) throw new GitHubError("missing");
    if (answer.code !== 200) throw new GitHubError("failed");
    return answer.body;
  }

  /** Whose token it is. */
  async login(token: string): Promise<string> {
    const { login } = (await this.#get("/user", token)) ?? {};
    if (typeof login !== "string") throw new GitHubError("failed");
    return login;
  }

  async title(issue: string, token: string): Promise<string> {
    const [repo, number] = issue.split("#");
    const { title } = (await this.#get(`/repos/${repo}/issues/${number}`, token)) ?? {};
    if (typeof title !== "string") throw new GitHubError("failed");
    return title.slice(0, 200);
  }

  /** Pull requests this person wrote that were merged in the range. */
  async merged(person: string, token: string, range: { from: number; to: number }, now: number): Promise<MergedPull[]> {
    for (const [key, { at }] of this.#kept) if (now - at >= FRESH_MS) this.#kept.delete(key);
    const key = `${person}:${range.from}:${range.to}`;
    const kept = this.#kept.get(key);
    if (kept) return kept.pulls;
    const pulls = this.#merged(token, range);
    this.#kept.set(key, { at: now, pulls });
    return pulls;
  }

  async #merged(token: string, { from, to }: { from: number; to: number }): Promise<MergedPull[]> {
    const second = (at: number) => new Date(at).toISOString().replace(/\.\d+Z$/, "Z");
    const search = new URLSearchParams({ q: `is:pr is:merged author:@me merged:${second(from)}..${second(to - 1)}`, per_page: String(MOST) });
    const { items } = (await this.#get(`/search/issues?${search}`, token)) ?? {};
    if (!Array.isArray(items)) throw new GitHubError("failed");
    return items.flatMap((item): MergedPull[] => {
      const issue = parseIssue(String(item?.html_url));
      const at = Date.parse(item?.pull_request?.merged_at ?? item?.closed_at);
      if (!issue || !(at >= from && at < to)) return [];
      return [{ issue, key: `github.com/${issue.split("#")[0]}`, at, title: String(item.title).slice(0, 200) }];
    });
  }

  forget(person: string) {
    for (const key of this.#kept.keys()) if (key.startsWith(`${person}:`)) this.#kept.delete(key);
  }
}
