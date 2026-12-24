/**
 * Turns any form of a git remote into "host/owner/repo", so SSH and HTTPS clones
 * of one repo match. Usernames, passwords, and tokens in the URL are removed.
 * Returns undefined for local paths and anything it cannot read safely.
 */
export function normalizeGitRemote(remote: string): string | undefined {
  const input = remote.trim();
  let host: string;
  let path: string;

  if (/^[a-z][a-z\d+.-]*:\/\//i.test(input)) {
    // scheme://user:secret@host:port/path?query
    const match = /^(?:https?|ssh|git):\/\/(?:[^/?#]*@)?([^:/?#@\s]+)(?::\d+)?\/([^?#\s]+)/i.exec(input);
    if (!match) return undefined;
    host = match[1]!;
    path = match[2]!;
  } else {
    // scp style: git@github.com:owner/repo.git
    const match = /^(?:[^@/\\\s]+@)?([^:/\\@\s]{2,}):([^\\\s]+)$/.exec(input);
    if (!match) return undefined;
    host = match[1]!;
    path = match[2]!;
  }

  path = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  if (!host || !path) return undefined;
  host = host.toLowerCase();
  // GitHub ignores case in owner and repo names; other hosts may not.
  return `${host}/${host === "github.com" ? path.toLowerCase() : path}`;
}
