import { useState } from "react";
import { dayOf } from "./day.js";
import { dateText, fullDate } from "./format.js";
import { Icon } from "./icons.js";
import { PageHead, PersonLink, Table, useChange, useLoad, useShared } from "./shared.js";
import { Dialog, fieldsOf, Problem } from "./ui.js";
import { daysAway, workingDays, type PersonHours, type TimeOff } from "./work.js";

const STATUS: Record<TimeOff["status"], [name: string, tone: string]> = {
  waiting: ["Waiting", ""],
  approved: ["Approved", "good"],
  declined: ["Declined", "bad"],
};

export function TimeOffTable({ items }: { items: readonly TimeOff[] }) {
  const { api, me, reviews } = useShared();
  const { busy, problem, change } = useChange();
  return (
    <>
      <Problem text={problem} />
      <Table stack head={["Person", "Dates", "Kind", "Working days", "Status", ""]} text={[2, 3, 5]}>
        {items.map((item) => (
          <tr key={item.id}>
            <th scope="row">
              <PersonLink id={item.personId} />
            </th>
            <td>{fullDate.formatRange(dayOf(item.firstDay), dayOf(item.lastDay))}</td>
            <td>{item.kind}</td>
            <td>{workingDays(item)}</td>
            <td>
              <span className={`badge ${STATUS[item.status][1]}`}>{STATUS[item.status][0]}</span>
            </td>
            <td>
              <div className="row-actions">
                {item.personId === me.id && (
                  <button disabled={busy} onClick={() => change(() => api.remove("time-off", item.id))}>
                    {item.status === "declined" ? "Remove" : "Cancel"}
                  </button>
                )}
                {reviews && item.personId !== me.id && item.status !== "declined" && (
                  <button disabled={busy} onClick={() => change(() => api.decideTimeOff(item.id, "declined"))}>
                    Decline
                  </button>
                )}
                {reviews && item.status !== "approved" && (
                  <button className="primary" disabled={busy} onClick={() => change(() => api.decideTimeOff(item.id, "approved"))}>
                    Approve
                  </button>
                )}
              </div>
            </td>
          </tr>
        ))}
      </Table>
    </>
  );
}

export function TimeOffPage() {
  const { now, me, manages, reviews } = useShared();
  const loaded = useLoad("time-off", (api) => api.timeOff());
  const [asking, setAsking] = useState(false);
  const [editing, setEditing] = useState<PersonHours>();
  const today = dateText(now);
  const year = today.slice(0, 4);
  const coming = loaded?.timeOff.filter((item) => item.lastDay >= today) ?? [];
  const past = loaded?.timeOff.filter((item) => item.lastDay < today).reverse() ?? [];
  return (
    <>
      <PageHead title="Time off">
        <button className="primary" onClick={() => setAsking(true)}>
          <Icon name="add" /> {reviews ? "Add time off" : "Ask for time off"}
        </button>
      </PageHead>
      {loaded && (
        <>
          <h2>Coming up</h2>
          {coming.length > 0 ? <TimeOffTable items={coming} /> : <p className="muted">No time off is planned.</p>}
          <h2>Working days in {year}</h2>
          <Table stack head={["Person", "Allowed", "Taken or approved", "Left", ...(manages ? [""] : [])]}>
            {loaded.people.map((person) => {
              const used = daysAway(loaded.timeOff, person.id, `${year}-01-01`, `${year}-12-31`);
              return (
                <tr key={person.id}>
                  <th scope="row">
                    <PersonLink id={person.id} />
                  </th>
                  <td>{person.daysOff ?? "Not set"}</td>
                  <td>{used}</td>
                  <td>{person.daysOff === null ? "–" : person.daysOff - used}</td>
                  {manages && (
                    <td>
                      <div className="row-actions">
                        <button aria-label={`Edit hours and days of ${person.name}`} onClick={() => setEditing(person)}>
                          Edit
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
          </Table>
          {past.length > 0 && (
            <details>
              <summary>Past ({past.length})</summary>
              <TimeOffTable items={past} />
            </details>
          )}
        </>
      )}
      {asking && <AskForm key={me.id} today={today} approved={reviews} onClose={() => setAsking(false)} />}
      {editing && <HoursForm person={editing} onClose={() => setEditing(undefined)} />}
    </>
  );
}

function AskForm({ today, approved, onClose }: { today: string; approved: boolean; onClose: () => void }) {
  const { api } = useShared();
  const form = useChange();
  const [firstDay, setFirstDay] = useState(today);
  const [lastDay, setLastDay] = useState(today);
  return (
    <Dialog title={approved ? "Add time off" : "Ask for time off"} onClose={onClose}>
      <form
        onSubmit={(event) => {
          const kind = fieldsOf(event)("kind");
          form.change(() => api.askTimeOff({ kind, firstDay, lastDay }), onClose);
        }}
      >
        <label>
          Kind
          <input name="kind" list="time-off-kinds" defaultValue="Vacation" maxLength={50} autoComplete="off" required />
          <datalist id="time-off-kinds">
            {["Vacation", "Sick", "Personal", "Public holiday"].map((kind) => (
              <option key={kind} value={kind} />
            ))}
          </datalist>
        </label>
        <div className="pair">
          <label>
            First day
            <input
              type="date"
              value={firstDay}
              required
              onChange={(event) => {
                setFirstDay(event.target.value);
                if (event.target.value > lastDay) setLastDay(event.target.value);
              }}
            />
          </label>
          <label>
            Last day
            <input type="date" value={lastDay} min={firstDay} required onChange={(event) => setLastDay(event.target.value)} />
          </label>
        </div>
        <p className="muted">
          {firstDay && lastDay >= firstDay && `${workingDays({ firstDay, lastDay })} working ${workingDays({ firstDay, lastDay }) === 1 ? "day" : "days"}, Monday to Friday. `}
          It lowers the free hours in Forecast{approved ? "" : " once it is approved"}.
        </p>
        <Problem text={form.problem} />
        <div className="buttons">
          <button className="primary" disabled={form.busy}>
            {approved ? "Add" : "Ask"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** How much someone works. Forecast and Time off both count from it. */
export function HoursForm({ person, onClose }: { person: PersonHours; onClose: () => void }) {
  const { api } = useShared();
  const form = useChange();
  return (
    <Dialog title={`Hours of ${person.name}`} onClose={onClose}>
      <form
        onSubmit={(event) => {
          const field = fieldsOf(event);
          const days = field("days");
          form.change(
            () => api.setHours(person.id, { weeklyHours: Number(field("hours")), daysOff: days === "" ? null : Number(days) }),
            onClose,
          );
        }}
      >
        <label>
          Hours in a week
          <input name="hours" type="number" min="0" max="168" step="0.5" defaultValue={person.weeklyHours} required />
        </label>
        <label>
          Days off in a year (optional)
          <input name="days" type="number" min="0" max="366" step="1" defaultValue={person.daysOff ?? ""} />
        </label>
        <Problem text={form.problem} />
        <div className="buttons">
          <button className="primary" disabled={form.busy}>
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}
