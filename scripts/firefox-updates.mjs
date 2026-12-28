// Writes the file that installed copies of the Firefox extension look at for updates, which Firefox does by itself.
// Usage: node scripts/firefox-updates.mjs manifest.json signed.xpi address > firefox-updates.json
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const [manifestFile, file, address] = process.argv.slice(2);
if (!address?.startsWith("https://")) {
  console.error("Give the manifest, the signed file, and the https address it will have");
  process.exit(1);
}
const { version, browser_specific_settings } = JSON.parse(readFileSync(manifestFile, "utf8"));
const { id, strict_min_version } = browser_specific_settings.gecko;
const update_hash = `sha256:${createHash("sha256").update(readFileSync(file)).digest("hex")}`;
const updates = [{ version, update_link: address, update_hash, applications: { gecko: { strict_min_version } } }];
console.log(JSON.stringify({ addons: { [id]: { updates } } }, null, 2));
