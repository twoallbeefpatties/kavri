// Checks that a built browser extension holds every file it names, asks for no more access than it should, and that
// a release has its own version. Usage: node scripts/check-browser.mjs folder [v1.2.3]
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [folder, tag] = process.argv.slice(2);
const manifest = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"));
const { action, background, icons, options_ui, version } = manifest;
const pages = [action.default_popup, options_ui.page];
const named = pages.flatMap((page) =>
  existsSync(join(folder, page)) ? [...readFileSync(join(folder, page), "utf8").matchAll(/(?:src|href)="([^":#]+)"/g)].map(([, path]) => path) : [],
);
const needed = [...pages, ...named, background.service_worker, ...(background.scripts ?? []), ...Object.values(icons), ...Object.values(action.default_icon ?? {})];
const problems = needed.filter((path) => path && !existsSync(join(folder, path))).map((path) => `Missing: ${path}`);
for (const key of ["content_scripts", "host_permissions"]) if (manifest[key]) problems.push(`Never have ${key}`);
if (tag && version !== tag.replace(/^v/, "").split("-")[0]) problems.push(`Version ${version} is not ${tag}`);
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`${folder} is complete, version ${version}`);
