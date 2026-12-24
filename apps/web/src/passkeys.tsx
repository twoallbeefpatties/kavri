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
    if (error instanceof DOMException && error.name === "InvalidStateError") throw new Error("This device already has a passkey for you.");
  }
  throw new Error("No passkey was used. Try again, or use your password.");
}

export async function signInWithPasskey(api: Api): Promise<Me> {
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(await api.startPasskeySignIn());
  const credential = (await asked(navigator.credentials.get({ publicKey }))) as PublicKeyCredential;
  return api.signInWithPasskey(credential.toJSON());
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
        <button onClick={() => setAdding(true)}>Add passkey</button>
      ) : (
        <p className="muted">To add one, open Kavri over HTTPS at its name, in a current browser.</p>
      )}
      {adding && (
        <Dialog title="Add passkey" closeName="Cancel" onClose={() => setAdding(false)}>
          <form
            onSubmit={(event) => {
              const field = fieldsOf(event);
              change(
                async () => {
                  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(await api.startPasskey(field("password"), me.twoFactor ? field("code") : undefined));
                  const credential = (await asked(navigator.credentials.create({ publicKey }))) as PublicKeyCredential;
                  await api.addPasskey(field("name"), credential.toJSON());
                },
                () => setAdding(false),
              );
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
                {busy ? "Waiting for your device…" : "Continue"}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </section>
  );
}
