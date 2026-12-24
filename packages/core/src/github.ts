import type { WorkContext } from "./types.js";

/** Owners and repos as GitHub allows them, so a link made from one can only lead to GitHub. */
const NAME = "[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9._-]+";
const SHORT = new RegExp(`^(${NAME})#([1-9]\\d{0,9})$`);
const LONG = new RegExp(`^(?:https?://)?(?:www\\.)?github\\.com/(${NAME})/(?:issues|pull)/([1-9]\\d{0,9})(?:[/?#].*)?$`, "i");

/** An issue or pull request as `owner/repo#12`, from that or from its address. Undefined if it is neither. */
export function parseIssue(text: string): string | undefined {
  const found = SHORT.exec(text.trim()) ?? LONG.exec(text.trim());
  return found ? `${found[1]}#${found[2]}` : undefined;
}

/** GitHub sends the address of a pull request from here too. */
export const issueUrl = (issue: string) => `https://github.com/${issue.replace("#", "/issues/")}`;

/** The issue that a branch is probably for: GitHub names a branch made from issue 12 `12-its-title`. Only a suggestion. */
export function issueInBranch({ key, branch }: WorkContext): string | undefined {
  const repo = /^github\.com\/(.+)$/i.exec(key)?.[1];
  const number = /(?:^|\/)([1-9]\d{0,9})-/.exec(branch ?? "")?.[1];
  return repo && number ? `${repo}#${number}`.toLowerCase() : undefined;
}
