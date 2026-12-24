// Writes a release's version into everything that is published. Only the release workflow runs this: in the repo the
// version stays 0.0.1, which means "built from source". Usage: node scripts/set-release.mjs v1.2.3
import { readFileSync, writeFileSync } from "node:fs";

const version = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(process.argv[2] ?? "")?.[1];
if (!version || version.startsWith("0.0.")) {
  console.error("Give a version such as v1.2.3 or v1.2.3-rc.1, not below 0.1.0");
  process.exit(1);
}
const change = (path, changes) => {
  const url = new URL(`../${path}`, import.meta.url);
  writeFileSync(url, `${JSON.stringify({ ...JSON.parse(readFileSync(url, "utf8")), ...changes }, null, 2)}\n`);
};
for (const app of ["server", "cli", "vscode"]) change(`apps/${app}/package.json`, { version });
// Browsers take numbers only, and show the name.
change("apps/browser/public/manifest.json", { version: version.split("-")[0], version_name: version });
console.log(version);
