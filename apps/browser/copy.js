// The pages, icons, and manifest go beside the built scripts, so a browser can load the folder as it is. Firefox needs
// a few things said differently in the manifest, so it gets a folder of its own with the same scripts.
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const at = (path) => new URL(path, import.meta.url);
cpSync(at("public"), at("dist"), { recursive: true });

rmSync(at("dist-firefox"), { recursive: true, force: true });
cpSync(at("dist"), at("dist-firefox"), { recursive: true });
const { minimum_chrome_version, version_name, background, ...manifest } = JSON.parse(readFileSync(at("public/manifest.json"), "utf8"));
// Firefox looks here for a newer signed copy. A build from source stays as it is.
const UPDATES = "https://github.com/twoallbeefpatties/kavri/releases/latest/download/firefox-updates.json";
const firefox = {
  ...manifest,
  background: { scripts: [background.service_worker], type: "module" },
  // The usual rule here also turns http://localhost into https, where no server answers.
  content_security_policy: { extension_pages: "script-src 'self'" },
  browser_specific_settings: {
    gecko: {
      id: "kavri@kavri.local",
      strict_min_version: "142.0",
      ...(!manifest.version.startsWith("0.0.") && { update_url: UPDATES }),
      // Only to the person's own server, and only for sites they add. Firefox shows this when it is installed.
      data_collection_permissions: { required: ["browsingActivity"] },
    },
  },
};
writeFileSync(at("dist-firefox/manifest.json"), `${JSON.stringify(firefox, null, 2)}\n`);
