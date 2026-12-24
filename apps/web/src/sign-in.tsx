import { useEffect, useId, useState } from "react";
import { RefusedError, type Api, type Me } from "./api.js";
import { PasswordInput, Screen } from "./screen.js";
import { hasPasskeys, signInWithPasskey } from "./passkeys.js";
import { fieldsOf, Problem, useAction } from "./ui.js";

interface Props {
  api: Api;
  onDone: (me: Me) => void;
}

const MIN_PASSWORD = 12;

export function NewPassword({ label = "Password" }: { label?: string }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <PasswordInput id={id} autoComplete="new-password" minLength={MIN_PASSWORD} aria-describedby={`${id}-hint`} />
      <span className="sub" id={`${id}-hint`}>
        At least {MIN_PASSWORD} characters. A few random words work well.
      </span>
    </div>
  );
}

/** Phones offer the code from their messages or password manager for this field. */
export function CodeField({ focus = false, hint }: { focus?: boolean; hint?: string }) {
  return (
    <label>
      Code
      <input name="code" autoComplete="one-time-code" autoCapitalize="off" spellCheck={false} maxLength={40} required autoFocus={focus} />
      <span className="sub">{hint ?? "From your authenticator app, or one of your recovery codes."}</span>
    </label>
  );
}

export function SignIn({ api, notice, onDone }: Props & { notice: string }) {
  const { busy, problem, run } = useAction();
  // Kept only until the code is sent with it.
  const [waiting, setWaiting] = useState<{ email: string; password: string }>();
  if (waiting) {
    return (
      <Screen title="Enter your code">
        <p className="muted">Signing in as {waiting.email}.</p>
        <form
          key="code"
          className="fields"
          onSubmit={(event) => {
            const field = fieldsOf(event);
            void run(async () => onDone(await api.signIn(waiting.email, waiting.password, field("code"))));
          }}
        >
          <CodeField focus />
          <Problem text={problem} />
          <button className="primary" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
          <button type="button" className="link" onClick={() => setWaiting(undefined)}>
            Use another account
          </button>
        </form>
        <details>
          <summary>Lost your phone?</summary>
          <p>Use a recovery code. Without one, ask an owner or admin to turn off two-factor for you under Team. If that is you, run this on the server:</p>
          <pre>docker compose run --rm kavri user two-factor-off {waiting.email}</pre>
        </details>
      </Screen>
    );
  }
  return (
    <Screen title="Sign in">
      <p className="muted">{notice || "Welcome back."}</p>
      <form
        className="fields"
        onSubmit={(event) => {
          const field = fieldsOf(event);
          const account = { email: field("email"), password: field("password") };
          void run(async () => {
            try {
              onDone(await api.signIn(account.email, account.password));
            } catch (error) {
              if (!(error instanceof RefusedError && error.code === "code_needed")) throw error;
              setWaiting(account);
            }
          });
        }}
      >
        <label>
          Email
          <input name="email" type="email" autoComplete="username" maxLength={254} required autoFocus />
        </label>
        <div className="field">
          <label htmlFor="password">Password</label>
          <PasswordInput id="password" autoComplete="current-password" />
        </div>
        <Problem text={problem} />
        <button className="primary" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        {hasPasskeys() && (
          <button type="button" disabled={busy} onClick={() => void run(async () => onDone(await signInWithPasskey(api)))}>
            Use a passkey
          </button>
        )}
      </form>
      <details>
        <summary>Forgot your password?</summary>
        <p>Ask an owner or admin of this server for a new link. If that is you, run this on the server:</p>
        <pre>docker compose run --rm kavri user link you@example.com</pre>
      </details>
    </Screen>
  );
}

export function SetUp({ api, allowed, onDone }: Props & { allowed: boolean }) {
  const { busy, problem, run } = useAction();
  if (!allowed) {
    return (
      <Screen title="Set up Kavri">
        <p>
          The first account has to be made on the server's own computer. Open Kavri there, or run this and open the link
          it shows:
        </p>
        <pre>docker compose run --rm kavri user add you@example.com</pre>
      </Screen>
    );
  }
  return (
    <Screen title="Create your account">
      <p>You will be the owner of this server. Devices already connected keep working, and their time becomes yours.</p>
      <form
        className="fields"
        onSubmit={(event) => {
          const field = fieldsOf(event);
          const account = { name: field("name"), email: field("email"), password: field("password") };
          void run(async () => onDone(await api.setUp(account)));
        }}
      >
        <label>
          Name
          <input name="name" autoComplete="name" maxLength={100} required autoFocus />
        </label>
        <label>
          Email
          <input name="email" type="email" autoComplete="username" maxLength={254} required />
          <span className="sub">You sign in with it. Kavri never sends email.</span>
        </label>
        <NewPassword />
        <Problem text={problem} />
        <button className="primary" disabled={busy}>
          Create account
        </button>
      </form>
    </Screen>
  );
}

/** Opened from a link that an owner or admin sends, to join or to replace a forgotten password. */
export function Join({ api, token, onDone }: Props & { token: string }) {
  const [person, setPerson] = useState<{ name: string; email: string; twoFactor: boolean }>();
  const lookup = useAction();
  const { busy, problem, run } = useAction();
  const find = lookup.run;
  useEffect(() => void find(async () => setPerson(await api.linkOwner(token))), [api, token, find]);
  if (!person) {
    return (
      <Screen title="Choose a password">
        <Problem text={lookup.problem} />
        {lookup.problem && <a href="#timesheet">Go to sign in</a>}
      </Screen>
    );
  }
  return (
    <Screen title={`Hello, ${person.name}`}>
      <p>Choose a password for {person.email}.</p>
      <form
        className="fields"
        onSubmit={(event) => {
          const field = fieldsOf(event);
          void run(async () => onDone(await api.join(token, field("password"), person.twoFactor ? field("code") : undefined)));
        }}
      >
        <input name="email" type="email" autoComplete="username" defaultValue={person.email} hidden readOnly />
        <NewPassword />
        {person.twoFactor && <CodeField />}
        <Problem text={problem} />
        <button className="primary" disabled={busy}>
          Save and sign in
        </button>
      </form>
    </Screen>
  );
}
