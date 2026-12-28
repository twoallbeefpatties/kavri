/** What VS Code's git extension says about a commit. */
export interface LoggedCommit {
  readonly hash: string;
  readonly message: string;
  readonly authorDate?: Date;
  readonly authorEmail?: string;
  readonly commitDate?: Date;
}

export interface OwnCommit {
  id: string;
  at: number;
  subject: string;
}

const MAX_SUBJECT = 200;

/**
 * The commits this person has made since a moment. A pull or a change of branch brings in old commits and other
 * people's, which are left out. Only the first line of the message is kept.
 */
export function ownCommits(log: readonly LoggedCommit[], email: string, since: number): OwnCommit[] {
  return log.flatMap(({ hash, message, authorDate, authorEmail, commitDate }) => {
    // Git keeps whole seconds, so a commit can look a little older than it is.
    if (!commitDate || commitDate.getTime() < Math.floor(since / 1000) * 1000) return [];
    if (authorEmail?.toLowerCase() !== email.toLowerCase()) return [];
    const subject = message.trim().split(/\r?\n/, 1)[0]!.trim().slice(0, MAX_SUBJECT);
    // A rebase keeps the time a commit was first made.
    return subject ? [{ id: hash, at: (authorDate ?? commitDate).getTime(), subject }] : [];
  });
}

/** Reads the address out of `git var GIT_AUTHOR_IDENT`, such as "Ann <ann@example.com> 1766577600 -0500". */
export function emailIn(ident: string): string | undefined {
  return /<([^<>]+)> \d+ [+-]\d{4}\s*$/.exec(ident)?.[1];
}

/** Remembers commits made while they were not wanted. A rebase gives one another ID, but keeps its time. */
export class CommitGate {
  readonly #refused = new Set<number>();

  pass(commits: readonly OwnCommit[], wanted: boolean): OwnCommit[] {
    const fresh = commits.filter(({ at }) => !this.#refused.has(at));
    if (wanted) return fresh;
    for (const { at } of fresh) this.#refused.add(at);
    return [];
  }
}
