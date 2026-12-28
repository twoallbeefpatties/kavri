import { useState, type ReactNode } from "react";
import type { Api, Me } from "./api.js";
import { Appearance, SidebarChoice, WeekChoice } from "./customize.js";
import { ImportCard } from "./import-card.js";
import type { Look } from "./look.js";
import { CalendarCard, GitHubCard, ServerCard } from "./server-card.js";
import { useShared } from "./shared.js";
import { CodeField, NewPassword } from "./sign-in.js";
import { RemindersCard } from "./reminder-card.js";
import { PasskeysCard } from "./passkeys.js";
import { TwoFactorCard } from "./two-factor.js";
import { BackupsCard, EraseDays, KeepActivity } from "./your-data.js";
import { fieldsOf, Heading, Hint, Problem, useAction } from "./ui.js";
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
      <p className="muted footnote">
        The audit log shows owners and admins when you sign in or out or a try fails, and when you change your name, password, two-factor, passkeys, or devices, export your data, or submit a week for review or take it back. It also has changes you make to what others share, such as projects and tasks. It never shows them your time.
      </p>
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
        <Heading title="Appearance" hint="Saved in this browser only." />
        <Appearance look={look} onChange={onChange} />
      </section>
    ),
    sidebar: (
      <section className="card" id="sidebar">
        <Heading title="Sidebar" hint="Starred pages go to the top. Hidden pages stay here, so you can bring them back. Saved in this browser only." />
        <SidebarChoice look={look} permissions={permissions} onChange={onChange} />
      </section>
    ),
    recording: (
      <section className="card" id="recording">
        <Heading
          title="Recording"
          hint="These apply to all your devices, and to time recorded from now on. Each device chooses automatic tracking or timers only in its own settings, such as in the Kavri sidebar in VS Code."
        />
        <IdleTime onMe={onMe} />
      </section>
    ),
    reminders: <RemindersCard />,
    keyboard: (
      <section className="card" id="keyboard">
        <Heading title="Keyboard" hint="The arrows and T work on the Timesheet, when you are not typing in a field." />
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
    calendar: (
      <>
        <WeekChoice look={look} onChange={onChange} />
        <CalendarCard onMe={onMe} />
      </>
    ),
    github: <GitHubCard onMe={onMe} />,
    data: (
      <section className="card" id="data">
        <h2>Your data</h2>
        <div className="check-hint">
          <a href="/v1/export" download>
            Download all your data
          </a>
          <Hint about="the download">
            One JSON file with your time, recorded activity, notes, and plans, and the clients, projects, and tasks they link
            to. It cannot be loaded back in. For that, back up the server.
          </Hint>
        </div>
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
      <div className="check-hint">
        <p>End a recorded session after:</p>
        <Hint about="when a session ends">
          A shorter break stays part of the session. On a computer that does not say when it was last used, only the second one
          counts.
        </Hint>
      </div>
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
