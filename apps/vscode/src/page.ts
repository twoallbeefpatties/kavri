import { randomBytes } from "node:crypto";
import * as vscode from "vscode";

/** A page for a sidebar or tab. It can load only the extension's own style and script, and nothing from the network. */
export function page(webview: vscode.Webview, extensionUri: vscode.Uri, name: "sidebar" | "settings", body: string) {
  const file = (...path: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, ...path));
  const nonce = randomBytes(16).toString("hex");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
<meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="${file("media", "webview.css")}">
<title>Tymora</title>
</head>
<body class="${name}">
${body}
<script nonce="${nonce}" src="${file("dist", `${name}.js`)}"></script>
</body>
</html>`;
}

export function pageOptions(extensionUri: vscode.Uri): vscode.WebviewOptions {
  return {
    enableScripts: true,
    localResourceRoots: [vscode.Uri.joinPath(extensionUri, "media"), vscode.Uri.joinPath(extensionUri, "dist")],
  };
}
