// The version to package: the release's own, or one from the time. With the same version twice, VS Code writes over the
// files of the running copy, and its pages stop working until a reload.
import { readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync(new URL("package.json", import.meta.url), "utf8"));
console.log(version === "0.0.1" ? `0.0.${Math.floor(Date.now() / 60_000)}` : version);
