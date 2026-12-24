// Checks that a packaged VS Code extension holds every file it names, and that a release has its own version.
// Usage: node scripts/check-vsix.mjs file.vsix [v1.2.3]
import { execFileSync } from "node:child_process";

const [file, tag] = process.argv.slice(2);
const unzip = (...options) => execFileSync("unzip", options, { encoding: "utf8" });
const files = new Set(unzip("-Z1", file).split(/\r?\n/));
const { main, icon, version, contributes } = JSON.parse(unzip("-p", file, "extension/package.json"));
const needed = [main, icon, "dist/sidebar.js", "dist/settings.js", "media/webview.css", ...contributes.viewsContainers.activitybar.map((view) => view.icon)];
const missing = needed.filter((path) => !files.has(`extension/${path.replace(/^\.\//, "")}`));
if (missing.length > 0 || (tag && `v${version}` !== tag)) {
  console.error(missing.length > 0 ? `Missing: ${missing.join(", ")}` : `Version ${version} is not ${tag}`);
  process.exit(1);
}
console.log(`${file} is complete, version ${version}`);
