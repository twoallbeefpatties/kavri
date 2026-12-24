// The pages, icons, and manifest go beside the built scripts, so the browser can load the dist folder as it is.
import { cpSync } from "node:fs";
cpSync(new URL("public", import.meta.url), new URL("dist", import.meta.url), { recursive: true });
