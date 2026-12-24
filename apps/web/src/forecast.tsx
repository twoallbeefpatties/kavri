import { Fragment, useState } from "react";
import { dayOf } from "./day.js";
import { monthDay } from "./format.js";
import { PageHead, PersonLink, Table, To, useChange, useLoad, useShared } from "./shared.js";
import { HoursForm } from "./time-off.js";
import { Problem } from "./ui.js";
import { addDays, choicesOf, daysAway, freeHours, mondayText, nameOf, type PersonHours, type Plan } from "./work.js";

export function ForecastPage() {
  const { now, manages, catalog, api } = useShared();
  const { problem, change } = useChange();
  const thisWeek = mondayText(new Date(now));
  const [first, setFirst] = useState(thisWeek);
  const [editing, setEditing] = useState<PersonHours>();
  /** Projects given a line here before they have any hours. */
  const [added, setAdded] = useState<readonly string[]>([]);
  const weeks = [0, 1, 2, 3, 4, 5].map((week) => addDays(first, week * 7));
  const last = weeks.at(-1)!;
  const loaded = useLoad(`plans:${first}:${last}`, (api) => api.plans(first, last));
  const save = (plan: Plan) => change(() => api.setPlan(plan));
  return (
    <>
      <PageHead title="Forecast">
        <div className="stepper" role="group" aria-label="Weeks">
          <button onClick={() => setFirst(addDays(first, -42))} aria-label="Earlier weeks">
            ←
          </button>
          <span>{monthDay.formatRange(dayOf(first), dayOf(addDays(last, 6)))}</span>
          <button onClick={() => setFirst(addDays(first, 42))} aria-label="Later weeks">
            →
          </button>
        </div>
      </PageHead>
      <p className="muted">
        Hours planned for each person, against the hours they work in a week. Approved time off lowers the hours they have
        free. Plans never change recorded time.
      </p>
      <Problem text={problem} />
      {loaded && (
        <Table head={["Person", ...weeks.map((week) => (week === thisWeek ? "This week" : monthDay.format(dayOf(week))))]}>
          {loaded.people.map((person) => {
            const own = loaded.plans.filter((plan) => plan.personId === person.id);
            const projects = catalog.projects.filter(
              ({ id }) => own.some((plan) => plan.projectId === id) || added.includes(`${person.id} ${id}`),
            );
            const left = choicesOf(catalog.projects).filter((project) => !projects.includes(project));
            return (
              <Fragment key={person.id}>
                <tr>
                  <th scope="row">
                    <PersonLink id={person.id} />
                    <span className="sub">
                      {person.weeklyHours}h a week{" "}
                      {manages && (
                        <button className="link" aria-label={`Edit hours of ${person.name}`} onClick={() => setEditing(person)}>
                          Edit
                        </button>
                      )}
                    </span>
                  </th>
                  {weeks.map((week) => {
                    const planned = own.filter((plan) => plan.week === week).reduce((sum, plan) => sum + plan.hours, 0);
                    const away = daysAway(loaded.timeOff, person.id, week, addDays(week, 6));
                    const free = freeHours(person.weeklyHours, away, planned);
                    return (
                      <td key={week} className={free < 0 ? "load over" : "load"}>
                        {planned}h
                        <span className="track" aria-hidden="true">
                          <span style={{ width: `${Math.min(100, (planned / (person.weeklyHours || 1)) * 100)}%` }} />
                        </span>
                        <span className="sub">{free < 0 ? `${-free}h over` : free === 0 ? "Full" : `${free}h free`}</span>
                        {away > 0 && (
                          <span className="sub">
                            <To to="timeoff">
                              {away} {away === 1 ? "day" : "days"} off
                            </To>
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
                {projects.map((project) => (
                  <tr key={project.id} className="plan-row">
                    <th scope="row">
                      <To to={`projects/${project.id}`}>{project.name}</To>
                    </th>
                    {weeks.map((week) => {
                      const hours = own.find((plan) => plan.projectId === project.id && plan.week === week)?.hours ?? 0;
                      return (
                        <td key={week}>
                          {manages ? (
                            <input
                              // A new key shows what the server saved, in place of what was typed.
                              key={hours}
                              className="hours-field"
                              type="number"
                              min="0"
                              max="168"
                              step="0.5"
                              defaultValue={hours || ""}
                              placeholder="–"
                              aria-label={`Hours for ${person.name} on ${project.name}, week of ${monthDay.format(dayOf(week))}`}
                              onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
                              onBlur={({ currentTarget: field }) => {
                                if (!field.reportValidity() || Number(field.value) === hours) return;
                                save({ personId: person.id, projectId: project.id, week, hours: Number(field.value) });
                              }}
                            />
                          ) : hours ? (
                            `${hours}h`
                          ) : (
                            "–"
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
                {manages && left.length > 0 && (
                  <tr className="plan-row">
                    <th scope="row" colSpan={weeks.length + 1}>
                      <select
                        aria-label={`Plan ${person.name} on a project`}
                        value=""
                        onChange={(event) => setAdded([...added, `${person.id} ${event.target.value}`])}
                      >
                        <option value="">Plan a project…</option>
                        {left.map(({ id }) => (
                          <option key={id} value={id}>
                            {nameOf(catalog.projects, id)}
                          </option>
                        ))}
                      </select>
                    </th>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </Table>
      )}
      {editing && <HoursForm person={editing} onClose={() => setEditing(undefined)} />}
    </>
  );
}
