import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.js";
import { Store } from "./store.js";

const usage = `Usage:
  server                        Start the server
  server device add <name>      Create a device and show its token once
  server device list            List devices
  server device revoke <id>     Stop a device from connecting

Settings (environment variables):
  TYMORA_DB     Database file   (default ./data/tymora.sqlite)
  TYMORA_HOST   Listen address  (default 127.0.0.1, this computer only)
  TYMORA_PORT   Port            (default 4170)`;

async function main(args: string[]) {
  const [command, action, ...rest] = args;
  if (command !== undefined && command !== "device") return fail(usage);

  const port = Number(process.env.TYMORA_PORT ?? 4170);
  if (!Number.isInteger(port) || port < 0 || port > 65535) return fail("TYMORA_PORT must be a port number");

  // New files are readable by this user only. Has no effect on Windows.
  process.umask(0o077);
  const path = resolve(process.env.TYMORA_DB ?? "data/tymora.sqlite");
  mkdirSync(dirname(path), { recursive: true });
  const store = new Store(path);

  if (command === "device") {
    try {
      manageDevices(store, action, rest.join(" ").trim());
    } finally {
      store.close();
    }
    return;
  }

  const webRoot = fileURLToPath(new URL("../../web/dist", import.meta.url));
  const app = await buildApp({ store, logger: true, ...(existsSync(webRoot) ? { webRoot } : {}) });
  app.addHook("onClose", async () => store.close());
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void app.close());
  try {
    await app.listen({ host: process.env.TYMORA_HOST ?? "127.0.0.1", port });
  } catch (error) {
    await app.close();
    throw error;
  }
}

function manageDevices(store: Store, action: string | undefined, value: string) {
  if (action === "add" && value) {
    const { device, token } = store.createDevice(value);
    console.log(`Added ${device.name} (${device.id})\n\nToken, shown only once:\n${token}`);
  } else if (action === "list") {
    const devices = store.listDevices();
    if (devices.length === 0) console.log("No devices yet.");
    for (const device of devices) {
      console.log(`${device.id}  ${device.revokedAt === null ? "active " : "revoked"}  ${device.name}`);
    }
  } else if (action === "revoke" && value) {
    if (store.revokeDevice(value)) console.log("Revoked. Its token no longer works.");
    else fail("No active device has that ID. Run 'device list' to see them.");
  } else {
    fail(usage);
  }
}

function fail(message: string) {
  console.error(message);
  process.exitCode = 1;
}

await main(process.argv.slice(2));
