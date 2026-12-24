import { formatDuration } from "@kavri/core";
import { useState } from "react";
import { WhoseTime } from "./clients.js";
import { fullDate } from "./format.js";
import { Figure, Meter, Missing, PageHead, Table, To, useLoad, useShared } from "./shared.js";
import { TaskTable } from "./tasks.js";
import { TimeOffTable } from "./time-off.js";
import { addDays, daysAway, find, mondayText, nameOf, timeBy, timeIn, weekRange } from "./work.js";

const HOUR = 3_600_000;

function useWeek(monday: string) {
  const range = weekRange(monday);
  return {
    range,
    entries: useLoad(`time:${monday}`, (api) => api.time(range))?.entries ?? [],
    plans: useLoad(`plans:${monday}`, (api) => api.plans(monday, monday)),
  };
}

export function DashboardsPage({ item }: { item: string }) {
  const { catalog } = useShared();
  if (item) return find(catalog.people, item) ? <Person id={item} /> : <Missing to="dashboards" name="All dashboards" />;
  return <Overview />;
}

/** Arrows from week to week, up to this one. */
function useWeekStepper() {
  const { now } = useShared();
  const thisWeek = mondayText(new Date(now));
  const [monday, setMonday] = useState(thisWeek);
  const { start, end } = weekRange(monday);
  const stepper = (
    <div className="stepper" role="group" aria-label="Week">
      <button onClick={() => setMonday(addDays(monday, -7))} aria-label="Previous week">
        ←
      </button>
      <span>
        {monday === thisWeek && <strong>This week</strong>} {fullDate.formatRange(start, end - 1)}
      </span>
      <button onClick={() => setMonday(addDays(monday, 7))} disabled={monday >= thisWeek} aria-label="Next week">
        →
      </button>
    </div>
  );
  return { monday, stepper };
}

function Overview() {
  const { catalog, me, reviews } = useShared();
  const { monday, stepper } = useWeekStepper();
  const { range, entries, plans } = useWeek(monday);
  const people = plans?.people ?? [];
  const byPerson = new Map(timeBy(entries, range, (entry) => entry.personId).map(({ key, time }) => [key, time]));
  // Only the viewer's own time is all there. A share of anyone else's hours would look too low.
  const own = byPerson.get(me.id) ?? 0;
  const ownHours = find(people, me.id)?.weeklyHours ?? 0;
  const most = Math.max(...byPerson.values());
  const total = timeIn(entries, range);
  const projects = timeBy(entries, range, (entry) => entry.projectId);
  const clientOf = (projectId?: string) => find(catalog.projects, projectId)?.clientId ?? undefined;
  return (
    <>
      <PageHead title="Dashboards">{stepper}</PageHead>
      <div className="card figures">
        <Figure name="Accepted time" value={formatDuration(total)} />
        <Figure name="Your own" value={`${formatDuration(own)} of ${ownHours}h`} />
        <Figure name="Share of your week" value={ownHours ? `${Math.round((own / (ownHours * HOUR)) * 100)}%` : "–"} />
        <Figure name="Projects with time" value={String(projects.filter(({ key }) => key).length)} />
      </div>
      {total === 0 ? (
        <p className="empty">There is no accepted time in this week.</p>
      ) : (
        <div className="two-up">
          <Shares title="By project" none="No project" to="projects" list={catalog.projects} times={projects} />
          <Shares
            title="By client"
            none="No client"
            to="clients"
            list={catalog.clients}
            times={timeBy(entries, range, (entry) => clientOf(entry.projectId))}
          />
          <Shares
            title="By work type"
            none="No work type"
            list={catalog.workTypes}
            times={timeBy(entries, range, (entry) => entry.workTypeId)}
          />
          {reviews && people.length > 1 && (
            <section>
              <h2>By person</h2>
              <Table plain head={["Person", "Compared", "Time"]}>
                {people.map(({ id, name }) => {
                  const time = byPerson.get(id);
                  return (
                    <tr key={id}>
                      <th scope="row">
                        <To to={`dashboards/${id}`}>{name}</To>
                      </th>
                      <td>
                        {time === undefined ? (
                          <span className="muted">Nothing submitted</span>
                        ) : (
                          <Meter part={time / most} />
                        )}
                      </td>
                      <td>{time === undefined ? "–" : formatDuration(time)}</td>
                    </tr>
                  );
                })}
              </Table>
            </section>
          )}
        </div>
      )}
      <WhoseTime period="one week, and only what was accepted" />
    </>
  );
}

function Shares(props: {
  title: string;
  none: string;
  to?: string;
  list: readonly { id: string; name: string }[];
  times: { key: string | undefined; time: number }[];
}) {
  const most = Math.max(...props.times.map(({ time }) => time));
  return (
    <section>
      <h2>{props.title}</h2>
      <Table plain head={["Name", "Compared", "Time"]}>
        {props.times.map(({ key, time }) => {
          const name = nameOf(props.list, key) || props.none;
          return (
            <tr key={key ?? ""}>
              <th scope="row">{key && props.to ? <To to={`${props.to}/${key}`}>{name}</To> : name}</th>
              <td>
                <Meter part={time / most} />
              </td>
              <td>{formatDuration(time)}</td>
            </tr>
          );
        })}
      </Table>
    </section>
  );
}

/** Everything that links to one person, as far as this account may see it. */
function Person({ id }: { id: string }) {
  const { catalog, me } = useShared();
  const { monday, stepper } = useWeekStepper();
  const { range, entries, plans } = useWeek(monday);
  const away = useLoad("time-off", (api) => api.timeOff());
  const person = plans && find(plans.people, id);
  const own = entries.filter((entry) => entry.personId === id);
  const times = new Map(timeBy(own, range, (entry) => entry.projectId).map(({ key, time }) => [key, time]));
  const planned = plans?.plans.filter((plan) => plan.personId === id) ?? [];
  const hoursOn = (projectId: string) => planned.find((plan) => plan.projectId === projectId)?.hours ?? 0;
  const projects = catalog.projects.filter((project) => times.has(project.id) || hoursOn(project.id) > 0);
  const tasks = catalog.tasks.filter((task) => task.personId === id && !task.archived);
  const timeOff = away?.timeOff.filter((item) => item.personId === id) ?? [];
  const year = monday.slice(0, 4);
  const allowed = away && find(away.people, id)?.daysOff;
  return (
    <>
      <PageHead title={nameOf(catalog.people, id)} back={["dashboards", "All dashboards"]}>
        {person && stepper}
      </PageHead>
      {plans && !person && <p className="muted">You see {nameOf(catalog.people, id)}'s tasks. Their time is their own.</p>}
      {person && (
        <>
          <div className="card figures">
            <Figure name="Accepted time" value={formatDuration(timeIn(own, range))} />
            <Figure name="Planned" value={`${planned.reduce((sum, plan) => sum + plan.hours, 0)}h of ${person.weeklyHours}h`} />
            <Figure
              name={`Days off in ${year}`}
              value={`${daysAway(timeOff, id, `${year}-01-01`, `${year}-12-31`)}${allowed == null ? "" : ` of ${allowed}`}`}
            />
          </div>
          {id !== me.id && <p className="muted">You see only time they submitted on projects that need review.</p>}
        </>
      )}
      <h2>Tasks</h2>
      {tasks.length > 0 ? <TaskTable tasks={tasks} /> : <p className="muted">No tasks yet.</p>}
      {person && (
        <>
          <h2>Projects</h2>
          {projects.length === 0 ? (
            <p className="muted">No time or planned hours on projects in this week.</p>
          ) : (
            <Table stack head={["Project", "Time", "Planned"]}>
              {projects.map((project) => (
                <tr key={project.id}>
                  <th scope="row">
                    <To to={`projects/${project.id}`}>{project.name}</To>
                  </th>
                  <td>{formatDuration(times.get(project.id) ?? 0)}</td>
                  <td>{hoursOn(project.id)}h</td>
                </tr>
              ))}
            </Table>
          )}
          <div className="section-head">
            <h2>Time off</h2>
            <To to="timeoff">All time off</To>
          </div>
          {timeOff.length > 0 ? <TimeOffTable items={timeOff} /> : <p className="muted">No time off yet.</p>}
        </>
      )}
    </>
  );
}
