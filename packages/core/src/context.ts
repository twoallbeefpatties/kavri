import { normalizeGitRemote } from "./git.js";
import type { WorkContext } from "./types.js";

/** Longest key and branch the server accepts. */
const MAX_LENGTH = 500;

export interface RepoInfo {
  /** Name of the repo's folder, never its path. */
  folder: string;
  branch: string | undefined;
  remotes: readonly { name: string; url: string | undefined }[];
}

/** Uses origin when it can, so the key stays the same whichever branch is checked out. */
export function repoContext({ folder, branch, remotes }: RepoInfo): WorkContext {
  const origin = remotes.filter((remote) => remote.name === "origin");
  const others = remotes.filter((remote) => remote.name !== "origin");
  let key: string | undefined;
  for (const { url } of [...origin, ...others]) {
    key ??= url === undefined ? undefined : normalizeGitRemote(url);
  }
  return {
    key: (key ?? folderContext(folder).key).slice(0, MAX_LENGTH),
    ...(branch ? { branch: branch.slice(0, MAX_LENGTH) } : {}),
  };
}

/** For work with no usable git remote. Holds the folder's name, not where it is. */
export function folderContext(folder: string): WorkContext {
  return { key: `local/${folder}`.slice(0, MAX_LENGTH) };
}
