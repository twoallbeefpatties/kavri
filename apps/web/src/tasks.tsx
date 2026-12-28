import { formatDuration, issueUrl, parseIssue, shortKey } from "@kavri/core";
import { useRef, useState } from "react";
import { dateText, initialsOf, shortDay } from "./format.js";
import { Icon } from "./icons.js";
import { DeleteButton, PageHead, PersonLink, recentDays, Table, To, useChange, useLoad, useShared, ProjectLink } from "./shared.js";
import { PlayIcon } from "./timer.js";
import { Dialog, fieldsOf, Heading, Hint, messageOf, Problem } from "./ui.js";
import {
  choicesOf,
  COLUMN_IDS,
  COLUMNS,
  find,
  labelFor,
  nameOf,
  withTask,
  type Column,
  type Project,
  type Task,
  type WorkType,
} from "./work.js";

/** All time on each task that this person may see. */
function useTaskTimes() {
  const times = useLoad("task-times", (api) => api.taskTimes())?.tasks ?? [];
  return (id: string) => times.find((time) => time.taskId === id) ?? { person: 0, agent: 0 };
}

const BADGES: Record<Task["column"], string> = { todo: "", doing: "now-on", review: "waiting", done: "good" };

export function TaskTable({ tasks }: { tasks: readonly Task[] }) {
  const timeOf = useTaskTimes();
  return (
    <Table stack head={["Task", "Column", "Person", "Linked time"]} text={[2, 3]}>
      {tasks.map((task) => {
        const { person, agent } = timeOf(task.id);
        return (
          <tr key={task.id}>
            <th scope="row">
              <To to={`tasks/${task.key}`}>{task.name}</To>
              <span className="sub">{task.key}</span>
            </th>
            <td>
              <span className={`badge ${BADGES[task.column]}`}>{COLUMNS[task.column]}</span>
            </td>
            <td>
              <PersonLink id={task.personId} />
            </td>
            <td>
              {formatDuration(person)}
              {agent > 0 && <span className="sub">Agents: {formatDuration(agent)}</span>}
            </td>
          </tr>
        );
      })}
    </Table>
  );
}

/** Adds a task, or changes one. */
export function TaskForm({ task, projectId, onClose }: { task?: Task; projectId?: string; onClose: () => void }) {
  const { api, catalog, me } = useShared();
  const form = useChange();
  const nameBox = useRef<HTMLInputElement>(null);
  const [found, setFound] = useState("");
  /** Fills in the name from GitHub, but never over one that is there. */
  const nameAfter = (text: string) => {
    setFound("");
    const issue = parseIssue(text);
    if (!text.trim()) return;
    if (!issue) return setFound("This is not an issue on GitHub.");
    if (!me.github || nameBox.current?.value) return;
    api.issueTitle(issue).then(
      ({ title }) => nameBox.current && !nameBox.current.value && (nameBox.current.value = title),
      (error: unknown) => setFound(messageOf(error)),
    );
  };
  return (
    <Dialog title={task ? `Edit ${task.key}` : "Add task"} onClose={onClose}>
      <form
        onSubmit={(event) => {
          const field = fieldsOf(event);
          const fields = { name: field("name"), projectId: field("project"), personId: field("person") || null, issue: field("issue").trim() || null };
          form.change(() => (task ? api.change("tasks", task.id, fields) : api.add("tasks", fields)), onClose);
        }}
      >
        <label>
          What needs doing
          <input ref={nameBox} name="name" defaultValue={task?.name} maxLength={200} autoComplete="off" required />
        </label>
        <label>
          GitHub issue (optional)
          <input name="issue" defaultValue={task?.issue ?? ""} placeholder="owner/repo#12, or its address" maxLength={500} autoComplete="off" spellCheck={false} onBlur={(event) => nameAfter(event.target.value)} />
        </label>
        {found && <p className="muted">{found}</p>}
        <label>
          Project
          <select name="project" defaultValue={task?.projectId ?? projectId} required>
            {choicesOf(catalog.projects, task?.projectId ?? projectId).map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Person
          <select name="person" defaultValue={task?.personId ?? ""}>
            <option value="">Nobody yet</option>
            {catalog.people
              .filter(({ id, active }) => active || id === task?.personId)
              .map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
          </select>
        </label>
        {task && <p className="muted">Its time follows it to another project. Its key stays {task.key}.</p>}
        <Problem text={form.problem} />
        <div className="buttons">
          <button className="primary" disabled={form.busy}>
            {task ? "Save" : "Add task"}
          </button>
          {task && (
            <>
              <button
                type="button"
                disabled={form.busy}
                onClick={() => form.change(() => api.change("tasks", task.id, { archived: !task.archived }), onClose)}
              >
                {task.archived ? "Restore" : "Archive"}
              </button>
              <DeleteButton busy={form.busy} onDelete={() => form.change(() => api.remove("tasks", task.id), onClose)} />
            </>
          )}
        </div>
      </form>
    </Dialog>
  );
}

/** Tasks as cards in columns. The address holds either the project to show or the key of the task that is open. */
export function TasksPage({ item }: { item: string }) {
  const { catalog, api } = useShared();
  const { projects, people } = catalog;
  const timeOf = useTaskTimes();
  const move = useChange();
  const [projectId, setProjectId] = useState("");
  const [over, setOver] = useState<Column>();
  const [form, setForm] = useState<{ task?: Task }>();
  const open = catalog.tasks.find((task) => task.key === item);
  const asked = find(projects, item)?.id ?? "";
  // An open task keeps the project that was being shown.
  if (!open && projectId !== asked) setProjectId(asked);
  const ofProject = catalog.tasks.filter((task) => !projectId || task.projectId === projectId);
  const shown = ofProject.filter((task) => !task.archived);
  const archived = ofProject.filter((task) => task.archived);

  /** Drops a card in front of the one under the pointer, or after it on its lower half. */
  function drop(id: string, column: Column, target: Element, y: number) {
    const rest = shown.filter((task) => task.column === column && task.id !== id);
    const card = target.closest<HTMLElement>("[data-task]");
    if (card?.dataset.task === id) return;
    const at = rest.findIndex((task) => task.id === card?.dataset.task);
    const box = card?.getBoundingClientRect();
    const before = at < 0 ? undefined : rest[box && y > box.top + box.height / 2 ? at + 1 : at];
    move.change(() => api.change("tasks", id, { column, before: before?.id ?? null }));
  }

  if (projects.length === 0) {
    return (
      <>
        <PageHead title="Tasks" />
        <p>
          Every task belongs to a project. <To to="projects">Add a project first</To>.
        </p>
      </>
    );
  }
  return (
    <>
      <PageHead title="Tasks" hint="Drag a card to move it, or open it to see its time and change its column.">
        <button className="primary" onClick={() => setForm({})}>
          <Icon name="add" /> Add task
        </button>
      </PageHead>
      <div className="board-bar">
        <label>
          Project{" "}
          <select value={projectId} onChange={(event) => (location.hash = `tasks/${event.target.value}`)}>
            <option value="">All projects</option>
            {choicesOf(projects, projectId).map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Problem text={move.problem} />
      <div className="board">
        {COLUMN_IDS.map((column) => {
          const cards = shown.filter((task) => task.column === column);
          return (
            <section
              key={column}
              className={over === column ? "column over" : "column"}
              aria-label={COLUMNS[column]}
              onDragOver={(event) => {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setOver(column);
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(undefined);
              }}
              onDrop={(event) => {
                event.preventDefault();
                setOver(undefined);
                const id = event.dataTransfer.getData("text/plain");
                if (find(catalog.tasks, id)) drop(id, column, event.target as Element, event.clientY);
              }}
            >
              <h2>
                {COLUMNS[column]} <span className="muted">{cards.length}</span>
              </h2>
              <ul>
                {cards.map((task) => {
                  const time = timeOf(task.id).person;
                  const person = nameOf(people, task.personId);
                  return (
                    <li key={task.id} data-task={task.id}>
                      <a
                        href={`#tasks/${task.key}`}
                        draggable
                        onDragStart={(event) => {
                          event.dataTransfer.setData("text/plain", task.id);
                          event.dataTransfer.effectAllowed = "move";
                        }}
                        onDragEnd={() => setOver(undefined)}
                      >
                        {task.name}
                        <span className="sub">
                          {task.key} · {nameOf(projects, task.projectId)}
                          {task.issue && ` · ${task.issue.slice(task.issue.indexOf("#"))}`}
                        </span>
                        <span className="card-foot">
                          <span>{time > 0 && formatDuration(time)}</span>
                          {person && (
                            <span className="avatar" role="img" aria-label={person} title={person}>
                              {initialsOf(person)}
                            </span>
                          )}
                        </span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
      {archived.length > 0 && (
        <details>
          <summary>Archived ({archived.length})</summary>
          <TaskTable tasks={archived} />
        </details>
      )}
      <WorkTypes />
      {open && !form && (
        <Dialog key={open.id} title={open.name} onClose={() => (location.hash = `tasks/${projectId}`)}>
          <TaskDetails
            task={open}
            project={find(projects, open.projectId)}
            onEdit={() => setForm({ task: open })}
            onClose={() => (location.hash = `tasks/${projectId}`)}
          />
        </Dialog>
      )}
      {form && (
        <TaskForm
          {...form}
          {...(projectId && { projectId })}
          onClose={() => setForm(undefined)}
        />
      )}
    </>
  );
}

function TaskDetails(props: { task: Task; project: Project | undefined; onEdit: () => void; onClose: () => void }) {
  const { task, project, onEdit, onClose } = props;
  const { api, catalog, me, now, startTimer } = useShared();
  const { busy, problem, change } = useChange();
  const { agent } = useTaskTimes()(task.id);
  const linked = useLoad(`task:${task.id}`, () => api.timeOfTask(task.id))?.entries;
  const range = recentDays(now);
  const recent = useLoad(`review:${range.start}`, () => api.review(range.start, range.end));
  const time = (linked ?? []).reduce((sum, entry) => sum + entry.end - entry.start, 0);
  const saved = recent?.entries.filter((entry) => entry.status === "accepted" && entry.actor.type === "person") ?? [];
  const loose = saved.filter((entry) => !entry.taskId && entry.projectId === task.projectId);
  const waiting = recent?.drafts.filter((draft) => draft.toAccept !== false && draft.actor.type === "person" && draft.taskId === task.id) ?? [];
  const client = find(catalog.clients, project?.clientId);
  const when = ({ start, end }: { start: number; end: number }) => (
    <To to={`timesheet/${dateText(start)}`}>{`${shortDay(start)}, ${formatDuration(end - start)}`}</To>
  );
  return (
    <div className="task">
      <dl>
        <dt>Key</dt>
        <dd>
          {task.key}
          {task.archived && " (archived)"}
        </dd>
        <dt>Project</dt>
        <dd>{project && <ProjectLink project={project} />}</dd>
        {task.issue && (
          <>
            <dt>Issue</dt>
            <dd>
              <a href={issueUrl(task.issue)} target="_blank" rel="noreferrer">
                {task.issue}
              </a>
            </dd>
          </>
        )}
        <dt>Client</dt>
        <dd>{client ? <To to={`clients/${client.id}`}>{client.name}</To> : "None"}</dd>
        <dt>Person</dt>
        <dd>
          <PersonLink id={task.personId} />
        </dd>
        <dt>
          <label htmlFor="task-column">Column</label>
        </dt>
        <dd>
          <select
            id="task-column"
            value={task.column}
            disabled={busy}
            onChange={(event) => {
              const column = event.target.value as Column;
              change(() => api.change("tasks", task.id, { column }));
            }}
          >
            {COLUMN_IDS.map((column) => (
              <option key={column} value={column}>
                {COLUMNS[column]}
              </option>
            ))}
          </select>
        </dd>
      </dl>
      <div className="buttons">
        <button className="primary" onClick={() => {
            startTimer({ key: labelFor(project) }, task.id);
            onClose();
          }}>
          <PlayIcon /> Start timer
        </button>
        <button onClick={onEdit}>Edit</button>
      </div>
      <Problem text={problem} />
      <h3>Linked time: {formatDuration(time)}</h3>
      {agent > 0 && <p className="muted">Agents worked {formatDuration(agent)} on it, not counted here.</p>}
      {linked?.length === 0 && <p className="muted">No time to show yet.</p>}
      <ul className="entry-list">
        {(linked ?? []).map((entry) => {
          const own = saved.find(({ id }) => id === entry.id);
          return (
            <li key={entry.id}>
              <span>
                {entry.personId === me.id ? when(entry) : `${shortDay(entry.start)}, ${formatDuration(entry.end - entry.start)}`}
                <span className="sub">
                  {[nameOf(catalog.people, entry.personId), shortKey(entry.key), nameOf(catalog.workTypes, entry.workTypeId)]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              {own && (
                <button disabled={busy} onClick={() => change(() => api.save(withTask(own, undefined)))}>
                  Unlink
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {waiting.length > 0 && (
        <>
          <h3>To accept, probably for this task</h3>
          <ul className="entry-list">
            {waiting.map((draft) => (
              <li key={draft.id}>
                <span>
                  {when(draft)}
                  <span className="sub">{draft.context.branch ?? shortKey(draft.context.key)}</span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {loose.length > 0 && (
        <>
          <h3>Your other time on this project</h3>
          <ul className="entry-list">
            {loose
              .slice(-8)
              .reverse()
              .map((entry) => (
                <li key={entry.id}>
                  <span>
                    {when(entry)}
                    <span className="sub">{entry.context.branch ?? shortKey(entry.context.key)}</span>
                  </span>
                  <button disabled={busy} onClick={() => change(() => api.save(withTask(entry, task)))}>
                    Link
                  </button>
                </li>
              ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** One list for the whole server. */
function WorkTypes() {
  const { catalog, manages } = useShared();
  const [open, setOpen] = useState<{ workType?: WorkType }>();
  const active = catalog.workTypes.filter(({ archived }) => !archived);
  if (active.length === 0 && !manages) return null;
  return (
    <>
      <Heading title="Work types" hint="Labels for the kind of work, on any time with or without a task." />
      <div className="group">
        {catalog.workTypes.map((workType) =>
          manages ? (
            <button key={workType.id} onClick={() => setOpen({ workType })}>
              {workType.name}
              {workType.archived && " (archived)"}
            </button>
          ) : (
            !workType.archived && (
              <span key={workType.id} className="badge">
                {workType.name}
              </span>
            )
          ),
        )}
        {manages && (
          <button onClick={() => setOpen({})}>
            <Icon name="add" /> Add work type
          </button>
        )}
      </div>
      {open && <WorkTypeForm {...open} onClose={() => setOpen(undefined)} />}
    </>
  );
}

function WorkTypeForm({ workType, onClose }: { workType?: WorkType; onClose: () => void }) {
  const { api } = useShared();
  const form = useChange();
  return (
    <Dialog title={workType ? "Edit work type" : "Add work type"} onClose={onClose}>
      <form
        onSubmit={(event) => {
          const field = fieldsOf(event);
          const fields = { name: field("name"), billable: field("billable") === "on" };
          form.change(() => (workType ? api.change("work-types", workType.id, fields) : api.add("work-types", fields)), onClose);
        }}
      >
        <label>
          Name
          <input name="name" defaultValue={workType?.name} placeholder="Development" maxLength={200} autoComplete="off" required />
        </label>
        <div className="check-hint">
          <label className="check">
            <input type="checkbox" name="billable" defaultChecked={workType?.billable ?? true} />
            <span>Billable</span>
          </label>
          <Hint about="billable">Counts at its project's hourly rate, if the project has one.</Hint>
        </div>
        <Problem text={form.problem} />
        <div className="buttons">
          <button className="primary" disabled={form.busy}>
            Save
          </button>
          {workType && (
            <>
              <button
                type="button"
                disabled={form.busy}
                onClick={() => form.change(() => api.change("work-types", workType.id, { archived: !workType.archived }), onClose)}
              >
                {workType.archived ? "Restore" : "Archive"}
              </button>
              <DeleteButton busy={form.busy} onDelete={() => form.change(() => api.remove("work-types", workType.id), onClose)} />
            </>
          )}
        </div>
      </form>
    </Dialog>
  );
}
