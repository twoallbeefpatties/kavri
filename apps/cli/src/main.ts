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
  keychain: systemKeychain(),
  lines: () => createInterface({ input: process.stdin }),
});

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
