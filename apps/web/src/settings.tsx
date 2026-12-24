import { useState } from "react";
import type { Api, Me } from "./api.js";
import { Appearance } from "./customize.js";
import { ImportCard } from "./import-card.js";
import type { Look } from "./look.js";
import { useShared } from "./shared.js";
import { NewPassword } from "./sign-in.js";
import { TwoFactorCard } from "./two-factor.js";
import { BackupsCard, EraseDays, KeepActivity } from "./your-data.js";
import { fieldsOf, Problem, useAction } from "./ui.js";

export function ProfilePage(props: {
  api: Api;
  me: Me;
  onMe: (me: Me) => void;
  onSignOut: () => void;
  onFail: (error: unknown) => void;
}) {
  const { api, me, onMe, onFail } = props;
  return (
    <>
      <div className="page-head">
        <h1>My profile</h1>
        <button onClick={props.onSignOut}>Sign out</button>
      </div>
      <section className="card">
        <h2>You</h2>
        <NameForm api={api} me={me} onMe={onMe} onFail={onFail} />
      </section>
      <section className="card">
        <h2>Password</h2>
        <PasswordForm api={api} onFail={onFail} />
      </section>
      <TwoFactorCard api={api} me={me} onMe={onMe} onFail={onFail} />
    </>
  );
}

export function SettingsPage({ look, onChange, onMe }: { look: Look; onChange: (changes: Partial<Look>) => void; onMe: (me: Me) => void }) {
  return (
    <>
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      <section className="card">
        <h2>Appearance</h2>
        <p className="muted">Saved in this browser only.</p>
        <Appearance look={look} onChange={onChange} />
      </section>
      <section className="card">
        <h2>Recording</h2>
        <p>
          Automatic tracking or timers only is set on each device. In VS Code, open the Kavri sidebar and choose its
          settings. Add and remove devices in <a href="#devices">Devices</a>.
        </p>
        <IdleTime onMe={onMe} />
      </section>
      <section className="card">
        <h2>Your data</h2>
        <p>
          <a href="/v1/export" download>
            Download all your data
          </a>
          <span className="sub">
            One JSON file with your time, recorded activity, notes, plans, and time off, and the clients, projects, and
            tasks they link to. It cannot be loaded back in. For that, back up the server.
          </span>
        </p>
        <KeepActivity onMe={onMe} />
        <EraseDays />
      </section>
      <ImportCard />
      <BackupsCard />
    </>
  );
}

/** When a recorded session ends. The API takes any number of minutes in the range. */
const LIMITS = [
  { name: "awayMinutes", label: "Away from the computer", end: "without touching it", choices: [3, 5, 10, 15, 20, 30] },
  { name: "idleMinutes", label: "Using other apps", end: "without VS Code", choices: [5, 10, 15, 20, 30, 45, 60, 90, 120] },
] as const;

function IdleTime({ onMe }: { onMe: (me: Me) => void }) {
  const { api, me, onFail } = useShared();
  const { busy, problem, run } = useAction(onFail);
  const [saved, setSaved] = useState(false);
  return (
    <div className="fields">
      <p>End a recorded session after:</p>
      {LIMITS.map(({ name, label, end, choices }) => (
        <label key={name}>
          {label}
          <select
            value={me[name]}
            disabled={busy}
            onChange={(event) => {
              const minutes = Number(event.target.value);
              setSaved(false);
              void run(async () => {
                onMe(await api.changeMe({ [name]: minutes }));
                setSaved(true);
              });
            }}
          >
            {[...new Set<number>([...choices, me[name]])]
              .sort((a, b) => a - b)
              .map((minutes) => (
                <option key={minutes} value={minutes}>
                  {minutes} minutes {end}
                </option>
              ))}
          </select>
        </label>
      ))}
      <p className="muted">
        A shorter break stays part of the session. On a computer that does not say when it was last used, only the second
        one counts. This applies to all your devices, and to time recorded from now on.
      </p>
      <Problem text={problem} />
      <span role="status">{saved && "Saved"}</span>
    </div>
  );
}

function NameForm({ api, me, onMe, onFail }: { api: Api; me: Me; onMe: (me: Me) => void; onFail: (error: unknown) => void }) {
  const { busy, problem, run } = useAction(onFail);
  const [saved, setSaved] = useState(false);
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        const name = fieldsOf(event)("name");
        setSaved(false);
        void run(async () => {
          onMe(await api.changeMe({ name }));
          setSaved(true);
        });
      }}
    >
      <p>
        Signed in as <strong>{me.email}</strong>
        <span className="sub">{me.role === "owner" ? "Owner of this server" : "User"}</span>
      </p>
      <label>
        Name
        <input name="name" defaultValue={me.name} autoComplete="name" maxLength={100} required />
      </label>
      <Problem text={problem} />
      <button disabled={busy}>Save name</button>
      <span role="status">{saved && "Saved"}</span>
    </form>
  );
}

function PasswordForm({ api, onFail }: { api: Api; onFail: (error: unknown) => void }) {
  const { busy, problem, run } = useAction(onFail);
  const [saved, setSaved] = useState(false);
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        const field = fieldsOf(event);
        const form = event.currentTarget;
        setSaved(false);
        void run(async () => {
          await api.changePassword(field("current"), field("password"));
          form.reset();
          setSaved(true);
        });
      }}
    >
      <label>
        Current password
        <input name="current" type="password" autoComplete="current-password" maxLength={200} required />
      </label>
      <NewPassword label="New password" />
      <Problem text={problem} />
      <button disabled={busy}>Change password</button>
      <span role="status">{saved && "Password changed. Every other browser was signed out."}</span>
    </form>
  );
}
