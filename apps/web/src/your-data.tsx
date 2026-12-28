import { useState } from "react";
import type { Erased, Me } from "./api.js";
import { dateAndClock } from "./format.js";
import { useLoad, useShared } from "./shared.js";
import { shiftDay } from "./day.js";
import { Dialog, fieldsOf, Hint, Problem, useAction } from "./ui.js";

const KEEP_CHOICES = [30, 60, 90, 180, 365, 730];

export function KeepActivity({ onMe }: { onMe: (me: Me) => void }) {
  const { api, me, onFail } = useShared();
  const { busy, problem, run } = useAction(onFail);
  const [saved, setSaved] = useState(false);
  // The API takes any number of days in a wider range.
  const choices = [...new Set([...KEEP_CHOICES, ...(me.keepActivityDays ? [me.keepActivityDays] : [])])].sort((a, b) => a - b);
  return (
    <div className="fields">
      <div className="labeled">
        <label>
          Keep recorded activity
          <select
            value={me.keepActivityDays ?? ""}
            disabled={busy}
            onChange={(event) => {
              const keepActivityDays = Number(event.target.value) || null;
              setSaved(false);
              void run(async () => {
                onMe(await api.changeMe({ keepActivityDays }));
                setSaved(true);
              });
            }}
          >
            <option value="">Until I delete it</option>
            {choices.map((days) => (
              <option key={days} value={days}>
                {days} days
              </option>
            ))}
          </select>
        </label>
        <Hint about="recorded activity">
          This is the minute-by-minute record your time is worked out from. Accepted time, notes, and commits always stay, and so
          does activity you have not accepted or deleted yet. Older activity goes once a day, after the backup.
        </Hint>
      </div>
      <p className="muted">Once activity is gone, undoing old time removes that time completely.</p>
      <Problem text={problem} />
      <span role="status">{saved && "Saved"}</span>
    </div>
  );
}

const plural = (count: number, one: string, many = `${one}s`) => (count === 0 ? [] : [`${count.toLocaleString()} ${count === 1 ? one : many}`]);

/** Such as "2 entries and 1 note". Empty when there is nothing. */
export function describeErased({ entries, drafts, activity, timers, notes, commits }: Erased): string {
  const parts = [
    ...plural(entries, "accepted or deleted entry", "accepted or deleted entries"),
    ...plural(drafts, "stretch not saved yet", "stretches not saved yet"),
    ...plural(activity, "recorded signal"),
    ...plural(timers, "timer"),
    ...plural(notes, "note"),
    ...plural(commits, "commit"),
  ];
  return new Intl.ListFormat("en", { type: "conjunction" }).format(parts);
}

/** Local midnight at the start of a day from a date field. */
const midnight = (date: string) => new Date(`${date}T00:00`);

export function EraseDays() {
  const { api, refresh, onFail } = useShared();
  const { busy, problem, run } = useAction(onFail);
  const [sure, setSure] = useState<{ start: number; end: number; first: string; last: string; found: string }>();
  const [done, setDone] = useState("");
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        const field = fieldsOf(event);
        const [first, last] = [field("first"), field("last")];
        const range = { start: midnight(first).getTime(), end: shiftDay(midnight(last), 1).getTime() };
        setDone("");
        void run(async () => {
          if (range.end <= range.start) throw new Error("The last day must be the same as the first, or later.");
          const found = describeErased(await api.erase(range, true));
          if (found) setSure({ ...range, first, last, found });
          else setDone("Nothing is recorded on those days.");
        });
      }}
    >
      <p>
        <strong>Delete days for good</strong>
        <span className="sub">Removes your time and everything recorded on those days, including your agents'.</span>
      </p>
      <div className="pair">
        <label>
          First day
          <input name="first" type="date" required />
        </label>
        <label>
          Last day
          <input name="last" type="date" required />
        </label>
      </div>
      {!sure && <Problem text={problem} />}
      <button disabled={busy}>See what would go</button>
      <span role="status">{done}</span>
      {sure && (
        <Dialog title="Delete for good?" closeName="Cancel" onClose={() => setSure(undefined)}>
          <div className="options">
            <p>
              {sure.first === sure.last ? longDay(sure.first) : `${longDay(sure.first)} to ${longDay(sure.last)}`}: {sure.found}.
            </p>
            <p>This cannot be undone here. Backups made before now still hold it until they are replaced.</p>
            <Problem text={problem} />
            <div className="buttons">
              <button
                type="button"
                className="danger"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api.erase(sure, false);
                    setSure(undefined);
                    setDone("Deleted for good.");
                    await refresh();
                  })
                }
              >
                Delete for good
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </form>
  );
}

const longDay = (date: string) => midnight(date).toLocaleDateString(undefined, { dateStyle: "long" });

const LATE_MS = 2 * 86_400_000;

/** Only for owners. Backups hold everyone's time, so they can be read only on the server itself. */
export function BackupsCard() {
  return useShared().me.permissions.includes("server.manage") ? <BackupState /> : null;
}

function BackupState() {
  const { now } = useShared();
  const backups = useLoad("backups", (api) => api.backups());
  if (!backups) return null;
  const { on, encrypted, keep, count, last, failed, copy } = backups;
  const isLate = (at: number | null) => at !== null && now - at > LATE_MS;
  const late = on && isLate(last);
  return (
    <section className="card">
      <h2>Backups</h2>
      {!on ? (
        <p>Daily backups are off. Set <code>KAVRI_BACKUP_KEEP</code> on the server to turn them on.</p>
      ) : (
        <>
          {failed || late ? (
            <p className="problem" role="alert">
              {failed ? "The last try did not work. The server's log says why." : "No backup was made in the last two days."}
            </p>
          ) : null}
          <p>
            {last === null ? "No backup yet." : `Last made ${dateAndClock.format(last)}.`} One is made each day, and the newest {keep} are
            kept{count > 0 && ` (${count} now)`}.
            <span className="sub">
              {encrypted
                ? "They are encrypted. Restoring one needs the backup password, or KAVRI_SECRET_KEY without one, so keep it somewhere other than this server."
                : "They are not encrypted, so anyone who gets hold of one can read everyone's time and password hashes. Set KAVRI_SECRET_KEY on the server to change that."}
            </span>
          </p>
          {!copy ? (
            <p>
              No second copy.
              <span className="sub">
                A backup on the same disk does not help if the disk fails. Set KAVRI_BACKUP_COPY on the server to a folder on
                another disk or computer, and each one is copied there too.
              </span>
            </p>
          ) : (
            <>
              {(copy.failed || copy.sameDisk || isLate(copy.last)) && (
                <p className="problem" role="alert">
                  {copy.failed
                    ? "The last backup could not be copied to the second folder. The server's log says why."
                    : copy.sameDisk
                      ? "The second folder seems to be on the same disk as the backups, so one failure could take both. Check that the other disk is connected."
                      : "Nothing was copied to the second folder in the last two days."}
                </p>
              )}
              <p>
                {copy.last === null ? "Nothing in the second folder yet." : `Newest copy in the second folder: ${dateAndClock.format(copy.last)}.`}
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}
