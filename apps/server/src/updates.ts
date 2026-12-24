import { isNewer, releaseOf, releasePage } from "@kavri/core";

const LATEST = "https://api.github.com/repos/twoallbeefpatties/kavri/releases/latest";
const DAY = 86_400_000;
const HOUR = 3_600_000;
const TIMEOUT_MS = 5_000;

export type AskLatest = () => Promise<{ code: number; body: any }>;

export interface UpdateStatus {
  /** The server's own release, or null when it was built from source. */
  release: string | null;
  /** A newer one that is ready to install. */
  newer: { release: string; url: string } | null;
  /** The last look did not work. */
  failed: boolean;
}

/** Says nothing about this server: not its version, its address, or who uses it. */
const askLatest: AskLatest = async () => {
  const response = await fetch(LATEST, {
    headers: { accept: "application/vnd.github+json", "user-agent": "Kavri" },
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { code: response.status, body: await response.json() };
};

/** Looks for a newer release, at most once a day, and only when an owner turned that on and opens the web app. */
export class Updates {
  readonly #ask: AskLatest;
  readonly #own: string | undefined;
  #found: { at: number; latest: Promise<string | undefined> } | undefined;

  constructor(version: string | undefined, ask: AskLatest = askLatest) {
    this.#own = releaseOf(version);
    this.#ask = ask;
  }

  get release(): string | undefined {
    return this.#own;
  }

  async status(looks: boolean, now: number): Promise<UpdateStatus> {
    const status = { release: this.#own ?? null, newer: null, failed: false };
    if (!looks || !this.#own) return status;
    if (!this.#found || now - this.#found.at >= DAY) this.#found = { at: now, latest: this.#look() };
    const found = this.#found;
    try {
      const latest = await found.latest;
      return { ...status, newer: latest && isNewer(latest, this.#own) ? { release: latest, url: releasePage(latest) } : null };
    } catch {
      // Tried again in an hour, not on every page.
      found.at = Math.min(found.at, now - DAY + HOUR);
      return { ...status, failed: true };
    }
  }

  async #look(): Promise<string | undefined> {
    const { code, body } = await this.#ask();
    if (code !== 200 || typeof body?.tag_name !== "string") throw new Error("GitHub did not answer as expected");
    // The address is made here from a checked version, never taken from the answer.
    const latest = releaseOf(body.tag_name.replace(/^v/, ""));
    // The files are added last, once the image is there. Until then there is nothing to update to.
    const ready = Array.isArray(body.assets) && body.assets.some((asset: any) => asset?.name === `kavri-vscode-${latest}.vsix`);
    return ready ? latest : undefined;
  }
}
