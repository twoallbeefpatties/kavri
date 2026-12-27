import type { Me } from "./api.js";
import { useChange, useLoad, useShared } from "./shared.js";
import { fieldsOf, Heading, Hint, Problem, useAction } from "./ui.js";

/** Meetings from the person's own calendar, offered on the timesheet. */
export function CalendarCard({ onMe }: { onMe: (me: Me) => void }) {
  const { api, me, onFail } = useShared();
  const { busy, problem, run } = useAction(onFail);
  const { calendar } = me;
  return (
    <section className="card" id="calendar">
      <Heading
        title="Meetings"
        hint="Meetings show in the Day view where you have no time, so one click can count them. They never count by themselves, since a calendar does not say whether you were there."
      />
      {calendar ? (
        <div className="fields">
          <p>
            <strong>On.</strong> Reading a calendar from {calendar.host}.
          </p>
          <label className="check">
            <input
              type="checkbox"
              checked={calendar.titles}
              disabled={busy}
              onChange={(event) => {
                const titles = event.target.checked;
                void run(async () => onMe(await api.setCalendar({ titles })));
              }}
            />
            <span>
              Show names of meetings
              <span className="sub">Only to you, while you look at a day. They are never saved.</span>
            </span>
          </label>
          <Problem text={problem} />
          <button disabled={busy} onClick={() => void run(async () => onMe(await api.removeCalendar()))}>
            Remove calendar
          </button>
        </div>
      ) : (
        <form
          className="fields"
          onSubmit={(event) => {
            const url = fieldsOf(event)("url");
            void run(async () => onMe(await api.setCalendar({ url })));
          }}
        >
          <label>
            Secret address in iCal format
            <input name="url" type="password" placeholder="https://…" maxLength={2000} autoComplete="off" spellCheck={false} required />
          </label>
          <p className="muted">
            Google Calendar, Outlook, and Fastmail give one in a calendar's settings. Anyone who has it can read the
            calendar, so it is kept on the server and never shown again.
          </p>
          <Problem text={problem} />
          <button disabled={busy}>{busy ? "Checking…" : "Add calendar"}</button>
        </form>
      )}
    </section>
  );
}

/** Merged pull requests beside the person's own time, and titles for tasks. */
export function GitHubCard({ onMe }: { onMe: (me: Me) => void }) {
  const { api, me, onFail } = useShared();
  const { busy, problem, run } = useAction(onFail);
  return (
    <section className="card" id="github">
      <Heading
        title="GitHub"
        hint="Pull requests you wrote show in the Day view when they were merged, for repos you record time in. They are never time by themselves. You can also name a task after its issue."
      />
      {me.github ? (
        <div className="fields">
          <p>
            <strong>On.</strong> Connected as {me.github.login}.
          </p>
          <Problem text={problem} />
          <button disabled={busy} onClick={() => void run(async () => onMe(await api.removeGithub()))}>
            Remove GitHub
          </button>
        </div>
      ) : (
        <form
          className="fields"
          onSubmit={(event) => {
            const token = fieldsOf(event)("token").trim();
            void run(async () => onMe(await api.setGithub(token)));
          }}
        >
          <label>
            Personal access token
            <input name="token" type="password" placeholder="github_pat_…" maxLength={500} autoComplete="off" spellCheck={false} required />
          </label>
          <p className="muted">
            <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">
              Make a fine-grained token
            </a>{" "}
            for the repos you work in, with read-only access to Issues and Pull requests and nothing else. It is kept on
            the server, left out of backups, and never shown again.
          </p>
          <Problem text={problem} />
          <button disabled={busy}>{busy ? "Checking…" : "Add GitHub"}</button>
        </form>
      )}
    </section>
  );
}

/** The currencies most people need. The API takes any code of three letters. */
const CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD", "NZD", "CHF", "JPY", "SEK", "NOK", "DKK", "PLN", "INR", "BRL", "MXN", "ZAR"];

/** What an owner sets for everyone. */
export function ServerCard() {
  const settings = useLoad("settings", (api) => api.serverSettings());
  const updates = useLoad("updates", (api) => api.updates());
  const { api, busy, problem, change } = useChange();
  const { me } = useShared();
  if (!settings) return null;
  return (
    <section className="card" id="server">
      <h2>Server</h2>
      <div className="fields">
        <label className="check">
          <input
            type="checkbox"
            checked={settings.requireTwoFactor}
            disabled={busy || (!me.twoFactor && !settings.requireTwoFactor)}
            onChange={(event) => {
              const requireTwoFactor = event.target.checked;
              change(() => api.changeServer({ requireTwoFactor }));
            }}
          />
          <span>
            Require two-factor sign-in
            <span className="sub">
              {me.twoFactor || settings.requireTwoFactor ? (
                "People without it have to set it up before they can do anything else here. Their devices keep recording."
              ) : (
                <>
                  Turn it on for yourself first, in <a href="#profile">My profile</a>.
                </>
              )}
            </span>
          </span>
        </label>
        <div className="labeled">
          <label>
            Currency of hourly rates
            <select value={settings.currency} disabled={busy} onChange={(event) => change(() => api.changeServer({ currency: event.target.value }))}>
              {[...new Set([...CURRENCIES, settings.currency])].map((code) => (
                <option key={code}>{code}</option>
              ))}
            </select>
          </label>
          <Hint about="the currency">Set a rate on a project to see what its time is worth in Reports.</Hint>
        </div>
        <p className="muted">Changing it does not convert rates.</p>
        {updates?.release && (
          <label className="check">
            <input
              type="checkbox"
              checked={settings.lookForUpdates}
              disabled={busy}
              onChange={(event) => {
                const lookForUpdates = event.target.checked;
                change(() => api.changeServer({ lookForUpdates }));
              }}
            />
            <span>
              Look for new versions
              <span className="sub">Asks GitHub once a day. It is told nothing about this server, but sees the internet address it asks from.</span>
            </span>
          </label>
        )}
        {updates && (
          <p className="muted">
            {updates.release ? (
              <>
                Version {updates.release}.{" "}
                {updates.newer ? (
                  <>
                    <a href={updates.newer.url} target="_blank" rel="noreferrer">
                      Version {updates.newer.release}
                    </a>{" "}
                    is out.
                  </>
                ) : updates.failed ? (
                  "GitHub could not be asked for a newer one. It is tried again in an hour."
                ) : (
                  settings.lookForUpdates && "There is no newer one."
                )}
              </>
            ) : (
              "This server was built from source, so there is no version to compare."
            )}
          </p>
        )}
        <Problem text={problem} />
      </div>
    </section>
  );
}
