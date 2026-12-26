import { useState, type ReactNode } from "react";
import type { Api, Me } from "./api.js";
import { Appearance, SidebarChoice } from "./customize.js";
import { ImportCard } from "./import-card.js";
import type { Look } from "./look.js";
import { CalendarCard, GitHubCard, ServerCard } from "./server-card.js";
import { useShared } from "./shared.js";
import { CodeField, NewPassword } from "./sign-in.js";
import { RemindersCard } from "./reminder-card.js";
import { PasskeysCard } from "./passkeys.js";
import { TwoFactorCard } from "./two-factor.js";
import { BackupsCard, EraseDays, KeepActivity } from "./your-data.js";
import { fieldsOf, Problem, useAction } from "./ui.js";
import { roleName } from "./work.js";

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
        <PasswordForm api={api} me={me} onFail={onFail} />
      </section>
      <TwoFactorCard api={api} me={me} onMe={onMe} onFail={onFail} />
      <PasskeysCard />
    </>
  );
}

const SECTIONS = {
  appearance: "Appearance",
  sidebar: "Sidebar",
  recording: "Recording",
  reminders: "Reminders",
  keyboard: "Keyboard",
  calendar: "Calendar",
  github: "GitHub",
  data: "Your data",
  import: "Import",
  server: "Server",
  backups: "Backups",
} as const;
type Section = keyof typeof SECTIONS;
/** Only for owners. */
const FOR_OWNERS: readonly Section[] = ["server", "backups"];
export const sectionsFor = (permissions: readonly string[]) =>
  (Object.entries(SECTIONS) as [Section, string][]).filter(([id]) => permissions.includes("server.manage") || !FOR_OWNERS.includes(id));

/** One section at a time. `section` comes from the address, such as #settings/import. */
export function SettingsPage(props: { look: Look; section: string; onChange: (changes: Partial<Look>) => void; onMe: (me: Me) => void }) {
  const { look, onChange, onMe } = props;
  const { permissions } = useShared().me;
  const sections = sectionsFor(permissions);
  const shown = sections.find(([id]) => id === props.section)?.[0] ?? "appearance";
  const cards: Record<Section, ReactNode> = {
    appearance: (
      <section className="card" id="appearance">
        <h2>Appearance</h2>
        <p className="muted">Saved in this browser only.</p>
        <Appearance look={look} onChange={onChange} />
      </section>
    ),
    sidebar: (
      <section className="card" id="sidebar">
        <h2>Sidebar</h2>
        <p className="muted">Saved in this browser only.</p>
        <SidebarChoice look={look} permissions={permissions} onChange={onChange} />
      </section>
    ),
    recording: (
      <section className="card" id="recording">
        <h2>Recording</h2>
        <p className="muted">
          Each device chooses automatic tracking or timers only. In VS Code, open the Kavri sidebar and choose its
          settings. Add and remove devices in <a href="#devices">Devices</a>.
        </p>
        <IdleTime onMe={onMe} />
      </section>
    ),
    reminders: <RemindersCard />,
    keyboard: (
      <section className="card" id="keyboard">
        <h2>Keyboard</h2>
        <p className="muted">The arrows and T work on the Timesheet, when you are not typing in a field.</p>
        <dl className="keys">
          <dt>
            <kbd>Ctrl</kbd> <kbd>K</kbd>
          </dt>
          <dd>Go to any page, project, or task, or start and stop a timer. On a Mac, press Command and K.</dd>
          <dt>
            <kbd>←</kbd> <kbd>→</kbd>
          </dt>
          <dd>The week before or after. In the Day view, the day before or after.</dd>
          <dt>
            <kbd>T</kbd>
          </dt>
          <dd>Back to today.</dd>
        </dl>
      </section>
    ),
    calendar: <CalendarCard onMe={onMe} />,
    github: <GitHubCard onMe={onMe} />,
    data: (
      <section className="card" id="data">
        <h2>Your data</h2>
        <p>
          <a href="/v1/export" download>
            Download all your data
          </a>
          <span className="sub">
            One JSON file with your time, recorded activity, notes, and plans, and the clients, projects, and
            tasks they link to. It cannot be loaded back in. For that, back up the server.
          </span>
        </p>
        <KeepActivity onMe={onMe} />
        <EraseDays />
      </section>
    ),
    import: <ImportCard />,
    server: <ServerCard />,
    backups: <BackupsCard />,
  };
  return (
    <>
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      <nav className="tabs" aria-label="Sections">
        {sections.map(([id, name]) => (
          <a key={id} href={`#settings/${id}`} aria-current={id === shown ? "page" : undefined}>
            {name}
          </a>
        ))}
      </nav>
      {cards[shown]}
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
        <span className="sub">{me.role === "owner" ? "Owner of this server" : roleName(me.role)}</span>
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

function PasswordForm({ api, me, onFail }: { api: Api; me: Me; onFail: (error: unknown) => void }) {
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
          await api.changePassword(field("current"), field("password"), me.twoFactor ? field("code") : undefined);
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
      {me.twoFactor && <CodeField />}
      <Problem text={problem} />
      <button disabled={busy}>Change password</button>
      <span role="status">{saved && "Password changed. Every other browser was signed out."}</span>
    </form>
  );
}
