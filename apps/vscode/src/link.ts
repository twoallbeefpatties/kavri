/** What the web app's link to VS Code says: vscode://kavri.kavri-vscode/connect?url=...&code=... Any page can make one, so it is only an offer. */
export function readLink(path: string, query: string): { url: string; code: string } | undefined {
  const values = new URLSearchParams(query);
  const [url, code] = [values.get("url") ?? "", values.get("code") ?? ""];
  if (path !== "/connect" || !/^[\w-]{20,200}$/.test(code) || !URL.canParse(url)) return undefined;
  const { protocol, origin, username, password } = new URL(url);
  return /^https?:$/.test(protocol) && !username && !password ? { url: origin, code } : undefined;
}
