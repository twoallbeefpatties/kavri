// Sends a packed browser extension to the Chrome Web Store, which publishes it once it has passed review. The store
// needs the first version, its listing, and its privacy answers by hand: see docs/stores.md. Only the release workflow
// runs this. Usage: node scripts/publish-chrome.mjs file.zip
// It needs CHROME_PUBLISHER_ID, CHROME_EXTENSION_ID, and CHROME_SERVICE_ACCOUNT, the JSON key of a service account.
import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

const STORE = "https://chromewebstore.googleapis.com";
const TOKENS = "https://oauth2.googleapis.com/token";
const LOOKS = 30;
const BETWEEN_MS = 5_000;

function fail(text) {
  console.error(text);
  process.exit(1);
}

const [file] = process.argv.slice(2);
const { CHROME_PUBLISHER_ID: publisher, CHROME_EXTENSION_ID: extension, CHROME_SERVICE_ACCOUNT: account } = process.env;
if (!file || !publisher || !extension || !account) fail("Give a zip file, and set CHROME_PUBLISHER_ID, CHROME_EXTENSION_ID, and CHROME_SERVICE_ACCOUNT");

/** Never shows what was sent, since that can hold the key or a token. */
async function call(what, url, options) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) fail(`${what} failed with ${response.status}: ${body.error?.message ?? body.error_description ?? "no reason given"}`);
  return body;
}

function readKey() {
  try {
    const { client_email, private_key } = JSON.parse(account);
    if (client_email && private_key) return { client_email, private_key };
  } catch {
    // The parser's own message can quote the key.
  }
  return fail("CHROME_SERVICE_ACCOUNT is not the JSON key of a service account");
}

async function signIn() {
  const { client_email, private_key } = readKey();
  const now = Math.floor(Date.now() / 1000);
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claim = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iss: client_email, scope: "https://www.googleapis.com/auth/chromewebstore", aud: TOKENS, iat: now, exp: now + 600 })}`;
  const assertion = `${claim}.${createSign("RSA-SHA256").update(claim).sign(private_key, "base64url")}`;
  const { access_token } = await call("Signing in", TOKENS, { method: "POST", body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }) });
  return access_token;
}

const headers = { authorization: `Bearer ${await signIn()}` };
const item = `publishers/${publisher}/items/${extension}`;
let { uploadState: state } = await call("The upload", `${STORE}/upload/v2/${item}:upload`, { method: "POST", headers: { ...headers, "content-type": "application/zip" }, body: readFileSync(file) });
for (let look = 0; /IN_PROGRESS$/.test(state) && look < LOOKS; look++) {
  await wait(BETWEEN_MS);
  // The upload goes on without us, so one look that fails is no reason to stop.
  const response = await fetch(`${STORE}/v2/${item}:fetchStatus`, { headers }).catch(() => undefined);
  if (!response || response.status === 429 || response.status >= 500) continue;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) fail(`Looking at the upload failed with ${response.status}: ${body.error?.message ?? "no reason given"}`);
  state = body.lastAsyncUploadState;
}
if (state !== "SUCCEEDED") fail(`The store did not take the file: ${state}`);
const { state: published, warningInfo } = await call("Publishing", `${STORE}/v2/${item}:publish`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: "{}" });
for (const { description } of warningInfo?.warnings ?? []) console.warn(description);
console.log(`Sent to the Chrome Web Store: ${published}`);
