import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { run } from "./cli.js";
import { systemKeychain } from "./keychain.js";

process.exitCode = await run(process.argv.slice(2), {
  env: process.env,
  cwd: process.cwd(),
  out: (text) => console.log(text),
  err: (text) => console.error(text),
  readToken,
  open: openPage,
  keychain: systemKeychain(),
  lines: () => createInterface({ input: process.stdin }),
});

/** The address is on screen too, so nothing is lost where there is no browser, such as over SSH. */
function openPage(page: string) {
  if (!process.stdin.isTTY) return;
  const [program, args]: [string, string[]] =
    process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", page]] : [process.platform === "darwin" ? "open" : "xdg-open", [page]];
  const child = spawn(program, args, { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}

/** Also takes a piped token. It is never an argument, since those end up in shell history. */
function readToken(prompt: string): Promise<string> {
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const input = createInterface({ input: process.stdin, output: silent, terminal: process.stdin.isTTY === true });
  process.stderr.write(prompt);
  return new Promise((resolve) => {
    let token = "";
    input.once("line", (line) => {
      token = line;
      input.close();
    });
    input.once("close", () => {
      process.stderr.write("\n");
      resolve(token);
    });
  });
}
