import { normalizeGitRemote, type TimerTask } from "@kavri/core";

/** A site the person chose to record. Nothing else is ever looked at. */
export interface Site {
  /** Without a port, such as "github.com". */
  host: string;
  /** Only pages under this part of the site, such as "/acme". Empty for all of it. */
  path: string;
  /** Whether to record the repo a page belongs to, or only the site's name. */
  repos: boolean;
}

/** Longest label the server accepts. */
const MAX_LENGTH = 500;
const REPO_HOSTS = new Set(["github.com", "gitlab.com", "bitbucket.org", "codeberg.org"]);
/** First parts of GitHub addresses that are pages of its own, not someone's name. */
const GITHUB_PAGES = new Set(
  ("about account advisories apps codespaces collections contact copilot customer-stories dashboard discussions enterprise events explore features " +
    "issues join login logout marketplace mcp models new notifications organizations orgs partners premium-support pricing pulls readme repos resources search security sessions settings " +
    "signup site solutions spark sponsors stars team topics trending user-attachments users watching why-github").split(" "),
);
/** The same for Codeberg, and other servers that run Forgejo or Gitea. */
const OTHER_PAGES = new Set("admin api assets attachments avatars explore issues login milestones notifications org pulls repo repo-avatars user users".split(" "));
/** The same for Bitbucket. */
const BITBUCKET_PAGES = new Set("account blog dashboard product repo site snippets support workspaces".split(" "));

/** Reads what the person typed, or the address of the page they are on. Undefined if it is not a website. */
export function readSite(text: string): { host: string; path: string; origin: string } | undefined {
  const input = text.trim();
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(input) ? input : `https://${input}`);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    // Whoever types a sign-in into an address does not mean to save it.
    if (!url.hostname || url.username || url.password || /[*\s]/.test(url.hostname)) return undefined;
    return { host: url.hostname, path: url.pathname.replace(/\/+$/, ""), origin: originOf(url) };
  } catch {
    return undefined;
  }
}

/** The part of a site that is worth suggesting for a page: on GitHub and others like it, the owner of the repo. */
export function suggestSite(address: string): string | undefined {
  const site = readSite(address);
  if (!site) return undefined;
  const repo = holdsRepos(site.host) ? repoOf(site.host, site.path) : undefined;
  return repo ? repo.split("/").slice(0, 2).join("/") : site.host;
}

/** Whether a page is one of Kavri's own, which is not work to record. */
export function isServer(address: string | undefined, server: string | undefined): boolean {
  return address !== undefined && server !== undefined && URL.canParse(address) && new URL(address).origin === new URL(server).origin;
}

/** Sites known to hold repos. For any other, such as a company's own GitLab, the person says so. */
export const holdsRepos = (host: string) => REPO_HOSTS.has(host);

/** What the browser is asked to allow. It has no ports, since these patterns cannot have one. */
export const originOf = (url: URL) => `${url.protocol}//${url.hostname}/*`;

export const nameOf = ({ host, path }: Site) => host + path;

/**
 * The label to record for a page, or undefined if it is not on a site the person chose.
 * It holds the site or the repo, never the rest of the address.
 */
export function labelOf(address: string | undefined, sites: readonly Site[]): string | undefined {
  const page = address === undefined ? undefined : readSite(address);
  if (!page) return undefined;
  const here = sites.filter(({ host, path }) => host === page.host && isUnder(page.path, path));
  // The narrowest choice decides, so one repo can be told apart on a site that is recorded by name.
  const site = here.sort((a, b) => b.path.length - a.path.length)[0];
  if (!site) return undefined;
  return (site.repos ? repoOf(page.host, page.path) : nameOf(site))?.slice(0, MAX_LENGTH);
}

/** GitHub ignores case in names, so other sites get the same treatment here: this only compares. */
function isUnder(page: string, path: string) {
  const [whole, part] = [page.toLowerCase(), path.toLowerCase()];
  return part === "" || whole === part || whole.startsWith(`${part}/`);
}

/** The same label a clone of the repo gets in VS Code. Pages that are not in a repo have none. */
function repoOf(host: string, path: string): string | undefined {
  const parts = path.split("/").filter(Boolean);
  // GitLab puts "-" between a project, which can be in groups of any depth, and its pages.
  const end = parts.indexOf("-");
  if (end >= 2) return remote(host, parts.slice(0, end));
  // Without it, a GitLab address can be of a group, and nothing tells the two apart.
  if (end >= 0 || /(^|\.)gitlab\./.test(host) || parts.length < 2) return undefined;
  const [owner, name] = [parts[0]!.toLowerCase(), parts[1]!.toLowerCase()];
  const pages = { "github.com": GITHUB_PAGES, "bitbucket.org": BITBUCKET_PAGES }[host] ?? OTHER_PAGES;
  if (pages.has(owner)) return undefined;
  // Someone's own pages: their settings on Bitbucket, and what they did elsewhere.
  if (host === "bitbucket.org" && name === "workspace") return undefined;
  return remote(host, parts.slice(0, 2));
}

const remote = (host: string, parts: string[]) => normalizeGitRemote(`https://${host}/${parts.join("/")}`);

/** The task whose key, such as BOOK-12, is written on the page's tab or in its address. */
export function suggestTask(text: string, tasks: readonly TimerTask[]): TimerTask | undefined {
  const keys = new Set(text.toUpperCase().match(/[A-Z][A-Z\d]*-\d+/g));
  return tasks.find(({ key }) => keys.has(key.toUpperCase()));
}
