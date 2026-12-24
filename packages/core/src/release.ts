/** Where releases are published, with the server's image and everything to install. */
export const RELEASES = "https://github.com/twoallbeefpatties/kavri/releases";

export const releasePage = (release: string) => `${RELEASES}/tag/v${release}`;

/** The VS Code extension of a release. Made from a checked version, never from an address that someone sends. */
export const extensionFile = (release: string) => `${RELEASES}/download/v${release}/kavri-vscode-${release}.vsix`;

const FORM = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** A published version, such as "1.2.3". Copies built from source are 0.0.x, which says nothing about their age. */
export function releaseOf(version: string | undefined): string | undefined {
  return version !== undefined && FORM.test(version) && !version.startsWith("0.0.") ? version : undefined;
}

/** Whether the first release came after the second. A test release, such as 1.2.3-rc.1, comes before 1.2.3. */
export function isNewer(a: string, b: string): boolean {
  const [one, two] = [FORM.exec(a), FORM.exec(b)];
  if (!one || !two) return false;
  for (const part of [1, 2, 3]) {
    const difference = Number(one[part]) - Number(two[part]);
    if (difference !== 0) return difference > 0;
  }
  if (one[4] === undefined || two[4] === undefined) return one[4] === undefined && two[4] !== undefined;
  return one[4].localeCompare(two[4], "en", { numeric: true }) > 0;
}

export interface Update {
  text: string;
  /** Where to get it. */
  url: string;
  /** The release the client can move to. Missing when it is the server that is old. */
  release?: string;
}

/**
 * What to say when a client and its server are from different releases. They are published together, so the
 * server's own release shows whether a client is old, and nobody else has to be asked.
 * @param what the client, as in "a newer version of the extension"
 */
export function updateFor(what: string, own: string | undefined, server: string | undefined): Update | undefined {
  const mine = releaseOf(own);
  const theirs = releaseOf(server);
  if (!mine || !theirs) return undefined;
  if (isNewer(theirs, mine)) return { text: `Version ${theirs} of ${what} is out. You have ${mine}.`, url: releasePage(theirs), release: theirs };
  if (isNewer(mine, theirs)) return { text: `The server has version ${theirs}, older than ${what} (${mine}). Update the server.`, url: releasePage(mine) };
  return undefined;
}
