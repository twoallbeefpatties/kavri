import { useEffect, useId, useState } from "react";
import type { Api, Me } from "./api.js";
import { PasswordInput, Screen } from "./screen.js";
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

export function SignIn({ api, notice, onDone }: Props & { notice: string }) {
  const { busy, problem, run } = useAction();
  return (
    <Screen title="Sign in">
      <p className="muted">{notice || "Welcome back."}</p>
      <form
        className="fields"
        onSubmit={(event) => {
          const field = fieldsOf(event);
          void run(async () => onDone(await api.signIn(field("email"), field("password"))));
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
      </form>
      <details>
        <summary>Forgot your password?</summary>
        <p>Ask an owner of this server for a new link. If that is you, run this on the server:</p>
        <pre>docker compose run --rm tymora user link you@example.com</pre>
      </details>
    </Screen>
  );
}

export function SetUp({ api, allowed, onDone }: Props & { allowed: boolean }) {
  const { busy, problem, run } = useAction();
  if (!allowed) {
    return (
      <Screen title="Set up Tymora">
        <p>
          The first account has to be made on the server's own computer. Open Tymora there, or run this and open the link
          it shows:
        </p>
        <pre>docker compose run --rm tymora user add you@example.com</pre>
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
          <span className="sub">You sign in with it. Tymora never sends email.</span>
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

/** Opened from a link that an owner sends, to join or to replace a forgotten password. */
export function Join({ api, token, onDone }: Props & { token: string }) {
  const [person, setPerson] = useState<{ name: string; email: string }>();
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
          void run(async () => onDone(await api.join(token, field("password"))));
        }}
      >
        <input name="email" type="email" autoComplete="username" defaultValue={person.email} hidden readOnly />
        <NewPassword />
        <Problem text={problem} />
        <button className="primary" disabled={busy}>
          Save and sign in
        </button>
      </form>
    </Screen>
  );
}
