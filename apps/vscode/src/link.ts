import { readServer } from "@kavri/client";

/** The web app's link to VS Code: vscode://kavri.kavri-vscode/connect?url=... Any page can make one, so it only offers an address to sign in to. */
export function readLink(path: string, query: string): { url: string } | undefined {
  const address = new URLSearchParams(query).get("url") ?? "";
  if (path !== "/connect" || !/^https?:/.test(address)) return undefined;
  const server = readServer(address);
  return "url" in server ? { url: new URL(server.url).origin } : undefined;
}
