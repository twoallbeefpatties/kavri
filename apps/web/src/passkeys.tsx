import { useState } from "react";
import type { Api, Me } from "./api.js";
import { agoText, fullDate } from "./format.js";
import { useChange, useLoad, useShared } from "./shared.js";
import { CodeField } from "./sign-in.js";
import { Dialog, fieldsOf, Problem } from "./ui.js";

/** Browsers offer them only over HTTPS and on this computer, and not at an address that is a number. */
export const hasPasskeys = () =>
  window.isSecureContext && typeof PublicKeyCredential !== "undefined" && "parseCreationOptionsFromJSON" in PublicKeyCredential && !/^[\d.]+$|:/.test(location.hostname);

/** The browser says the same thing for "cancelled", "took too long", and "none here". */
async function asked<T>(work: Promise<T | null>): Promise<T> {
  try {
    const found = await work;
    if (found) return found;
  } catch (error) {
    const name = error instanceof Error || error instanceof DOMException ? error.name : "unknown";
    if (name === "InvalidStateError") throw new Error("This device already has a passkey for you.");
    if (name !== "NotAllowedError" && name !== "AbortError") throw new Error(`Your browser or password manager could not use a passkey (${name}).`);
  }
  throw new Error("No passkey was used. Try again, or use your password.");
}

function base64url(data: BufferSource): string {
  const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join("")).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Not the browser's own toJSON: it refuses what the extensions of some password managers answer with, after they saved the passkey. */
function toJson({ rawId, type, response }: PublicKeyCredential) {
  const { clientDataJSON, attestationObject, authenticatorData, signature, userHandle } = response as Partial<AuthenticatorAttestationResponse & AuthenticatorAssertionResponse>;
  const parts = attestationObject ? { clientDataJSON, attestationObject } : { clientDataJSON, authenticatorData, signature, userHandle };
  const id = base64url(rawId);
  return {
    id,
    rawId: id,
    type,
    clientExtensionResults: {},
    response: Object.fromEntries(Object.entries(parts).flatMap(([name, data]) => (data ? [[name, base64url(data)]] : []))),
  };
}

export async function signInWithPasskey(api: Api): Promise<Me> {
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(await api.startPasskeySignIn());
  const credential = (await asked(navigator.credentials.get({ publicKey }))) as PublicKeyCredential;
  return api.signInWithPasskey(toJson(credential));
}

export function PasskeysCard() {
  const { me, now } = useShared();
  const { api, busy, problem, change } = useChange();
  const passkeys = useLoad("passkeys", (from) => from.passkeys())?.passkeys;
  const [adding, setAdding] = useState(false);
  return (
    <section className="card">
      <h2>Passkeys</h2>
      <p>
        Sign in with your fingerprint, face, or screen lock, with no password or code. A passkey works only at this web
        address, so a fake page cannot ask for it.
      </p>
      {passkeys && passkeys.length > 0 && (
        <ul className="entry-list">
          {passkeys.map(({ id, name, site, createdAt, usedAt }) => (
            <li key={id}>
              <span>
                {name}
                <span className="sub">
                  Added {fullDate.format(createdAt)}, {usedAt === null ? "not used yet" : `last used ${agoText(usedAt, Math.max(now, usedAt))}`}
                  {site !== location.hostname && `. Works at ${site} only`}
                </span>
              </span>
              <button className="danger" disabled={busy} onClick={() => change(() => api.removePasskey(id))} aria-label={`Remove ${name}`}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {!adding && <Problem text={problem} />}
      {hasPasskeys() ? (
        <button disabled={busy} onClick={() => setAdding(true)}>
          {busy && !adding ? "Waiting for your device…" : "Add passkey"}
        </button>
      ) : (
        <p className="muted">To add one, open Kavri over HTTPS at its name, in a current browser.</p>
      )}
      {adding && (
        <Dialog title="Add passkey" closeName="Cancel" onClose={() => setAdding(false)}>
          <form
            onSubmit={(event) => {
              const field = fieldsOf(event);
              change(async () => {
                const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(await api.startPasskey(field("password"), me.twoFactor ? field("code") : undefined));
                // Some password managers ask inside the page, where nothing outside an open dialog can be clicked.
                setAdding(false);
                const credential = (await asked(navigator.credentials.create({ publicKey }))) as PublicKeyCredential;
                await api.addPasskey(field("name"), toJson(credential));
              });
            }}
          >
            <label>
              Name
              <input name="name" placeholder="Laptop, phone, or password manager" maxLength={100} autoComplete="off" required autoFocus />
            </label>
            <label>
              Current password
              <input name="password" type="password" autoComplete="current-password" maxLength={200} required />
            </label>
            {me.twoFactor && <CodeField />}
            <p className="muted">Your browser then asks where to keep it. Your password keeps working.</p>
            <Problem text={problem} />
            <div className="buttons">
              <button className="primary" disabled={busy}>
                {busy ? "Checking…" : "Continue"}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </section>
  );
}
