import { formatDuration, type Range } from "@kavri/core";
import { useWhoseTime } from "./clients.js";
import { DrillRow } from "./drill.js";
import { fullDate } from "./format.js";
import { listedIn } from "./report.js";
import { DayBars, Empty, Figure, Meter, Missing, PageHead, PersonLink, Table, To, useLoad, useRemembered, useShared, useTime, ProjectLink } from "./shared.js";
import { TaskTable } from "./tasks.js";
import { addDays, daysIn, find, mondayText, nameOf, timeBy, timeIn, weekRange, type SharedEntry } from "./work.js";

const HOUR = 3_600_000;

function useWeek(monday: string) {
  const range = weekRange(monday);
  return {
    range,
    entries: useTime(range),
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
  const [monday, setMonday] = useRemembered("monday", thisWeek);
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
  const byPerson = new Map(timeBy(entries, range, (entry) => entry.personId).map(({ key, time }) => [key, time]));
  const planned = plans?.people ?? [];
  // Someone whose account is off is in no plan, but their time is in the total.
  const people = [...planned, ...catalog.people.filter(({ id }) => byPerson.has(id) && !find(planned, id))];
  // Only the viewer's own time is all there. A share of anyone else's hours would look too low.
  const own = byPerson.get(me.id) ?? 0;
  const ownHours = find(planned, me.id)?.weeklyHours ?? 0;
  const most = Math.max(...byPerson.values());
  const total = timeIn(entries, range);
  const whose = useWhoseTime("one week, without what you still have to accept");
  const projects = timeBy(entries, range, (entry) => entry.projectId);
  const clientOf = (projectId?: string) => find(catalog.projects, projectId)?.clientId ?? undefined;
  return (
    <>
      <PageHead title="Dashboards" hint={whose}>{stepper}</PageHead>
      <div className="card figures">
        <Figure name="Accepted time" value={formatDuration(total)}>
          {total > 0 && <DayBars days={daysIn(monday).map((day) => ({ day: day.start, accepted: timeIn(entries, day) }))} />}
        </Figure>
        <Figure name="Your own" value={`${formatDuration(own)} of ${ownHours}h`} />
        <Figure name="Share of your week" value={ownHours ? `${Math.round((own / (ownHours * HOUR)) * 100)}%` : "–"} />
        <Figure name="Projects with time" value={String(projects.filter(({ key }) => key).length)} />
      </div>
      {total === 0 ? (
        <Empty>There is no accepted time in this week.</Empty>
      ) : (
        <div className="two-up">
          <Shares title="By project" none="No project" to="projects" list={catalog.projects} entries={entries} range={range} keyOf={(entry) => entry.projectId} />
          <Shares
            title="By client"
            none="No client"
            to="clients"
            list={catalog.clients}
            entries={entries}
            range={range}
            keyOf={(entry) => clientOf(entry.projectId)}
          />
          <Shares
            title="By work type"
            none="No work type"
            list={catalog.workTypes}
            entries={entries}
            range={range}
            keyOf={(entry) => entry.workTypeId}
          />
          {reviews && people.length > 1 && (
            <section>
              <h2>By person</h2>
              <Table plain head={["Person", "Compared", "Time"]}>
                {people.map(({ id, name }) => {
                  const time = byPerson.get(id);
                  return (
                    <DrillRow
                      key={id}
                      id={`person ${id}`}
                      name={name}
                      title={<PersonLink id={id} />}
                      entries={listedIn(entries.filter((entry) => entry.personId === id), range)}
                      columns={3}
                    >
                      <td>
                        {time === undefined ? (
                          <span className="muted">Nothing submitted</span>
                        ) : (
                          <Meter part={time / most} />
                        )}
                      </td>
                      <td>{time === undefined ? "–" : formatDuration(time)}</td>
                    </DrillRow>
                  );
                })}
              </Table>
            </section>
          )}
        </div>
      )}
    </>
  );
}

function Shares(props: {
  title: string;
  none: string;
  to?: string;
  list: readonly { id: string; name: string }[];
  entries: readonly SharedEntry[];
  range: Range;
  keyOf: (entry: SharedEntry) => string | undefined;
}) {
  const { entries, range, keyOf } = props;
  const times = timeBy(entries, range, keyOf);
  const most = Math.max(...times.map(({ time }) => time));
  return (
    <section>
      <h2>{props.title}</h2>
      <Table plain head={["Name", "Compared", "Time"]}>
        {times.map(({ key, time }) => {
          const name = nameOf(props.list, key) || props.none;
          return (
            <DrillRow
              key={key ?? ""}
              id={`${props.title} ${key ?? ""}`}
              name={name}
              title={key && props.to ? <To to={`${props.to}/${key}`}>{name}</To> : name}
              entries={listedIn(entries.filter((entry) => keyOf(entry) === key), range)}
              columns={3}
            >
              <td>
                <Meter part={time / most} />
              </td>
              <td>{formatDuration(time)}</td>
            </DrillRow>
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
  const person = plans && find(plans.people, id);
  const own = entries.filter((entry) => entry.personId === id);
  const times = new Map(timeBy(own, range, (entry) => entry.projectId).map(({ key, time }) => [key, time]));
  const planned = plans?.plans.filter((plan) => plan.personId === id) ?? [];
  const hoursOn = (projectId: string) => planned.find((plan) => plan.projectId === projectId)?.hours ?? 0;
  const projects = catalog.projects.filter((project) => times.has(project.id) || hoursOn(project.id) > 0);
  const tasks = catalog.tasks.filter((task) => task.personId === id && !task.archived);
  return (
    <>
      <PageHead
        title={nameOf(catalog.people, id)}
        hint={person && id !== me.id && "You see only time they submitted on projects that need review."}
        back={["dashboards", "All dashboards"]}
      >
        {person && stepper}
      </PageHead>
      {plans && !person && <p className="muted">You see {nameOf(catalog.people, id)}'s tasks. Their time is their own.</p>}
      {person && (
        <>
          <div className="card figures">
            <Figure name="Accepted time" value={formatDuration(timeIn(own, range))}>
              {own.length > 0 && <DayBars days={daysIn(monday).map((day) => ({ day: day.start, accepted: timeIn(own, day) }))} />}
            </Figure>
            <Figure name="Planned" value={`${planned.reduce((sum, plan) => sum + plan.hours, 0)}h of ${person.weeklyHours}h`} />
          </div>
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
                <DrillRow
                  key={project.id}
                  id={project.id}
                  name={project.name}
                  title={<ProjectLink project={project} />}
                  entries={listedIn(own.filter((entry) => entry.projectId === project.id), range)}
                  columns={3}
                >
                  <td>{formatDuration(times.get(project.id) ?? 0)}</td>
                  <td>{hoursOn(project.id)}h</td>
                </DrillRow>
              ))}
            </Table>
          )}
        </>
      )}
    </>
  );
}
