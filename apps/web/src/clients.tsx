import { formatDuration, shortKey } from "@kavri/core";
import { useState, type ReactNode } from "react";
import type { RepoMatch } from "./api.js";
import { Icon } from "./icons.js";
import { DeleteButton, Empty, Facts, Missing, PageHead, PersonLink, Table, To, useChange, useLoad, useRecentTime, useShared, ProjectLink } from "./shared.js";
import { TaskForm, TaskTable } from "./tasks.js";
import { Dialog, fieldsOf, Hint, Problem } from "./ui.js";
import { repoFrom } from "./week.js";
import { choicesOf, find, mondayText, nameOf, rateAt, timeBy, timeIn, type Client, type Project } from "./work.js";
import { dayRange } from "@kavri/core";
import { moneyText } from "./format.js";

/** Active or archived, for the lists of clients and projects. */
function Listing<Item extends { id: string; archived: boolean }>(props: {
  items: readonly Item[];
  empty: string;
  head: string[];
  text: number[];
  row: (item: Item) => ReactNode;
}) {
  const [archived, setArchived] = useState(false);
  const shown = props.items.filter((item) => item.archived === archived);
  return (
    <>
      <div className="tabs" role="group" aria-label="Show">
        {[false, true].map((which) => (
          <button key={String(which)} aria-pressed={archived === which} onClick={() => setArchived(which)}>
            {which ? "Archived" : "Active"} ({props.items.filter((item) => item.archived === which).length})
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <Empty>{archived ? "Nothing is archived." : props.empty}</Empty>
      ) : (
        <Table stack head={props.head} text={props.text}>
          {shown.map((item) => (
            <tr key={item.id}>{props.row(item)}</tr>
          ))}
        </Table>
      )}
    </>
  );
}

/** Whose time the numbers on a page hold, since that depends on who is looking. */
export function useWhoseTime(period: string) {
  const { reviews } = useShared();
  return `Time is for ${period}. ${reviews ? "It is yours, and what others submitted for review." : "It is only your own."}`;
}

/** Save, archive, and delete, which clients and projects share. */
function RecordButtons({ kind, record, form, onClose, onDeleted }: {
  kind: "clients" | "projects";
  record: { id: string; archived: boolean } | undefined;
  form: ReturnType<typeof useChange>;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { api } = useShared();
  return (
    <>
      <Problem text={form.problem} />
      <div className="buttons">
        <button className="primary" disabled={form.busy}>
          Save
        </button>
        {record && (
          <>
            <button
              type="button"
              disabled={form.busy}
              onClick={() => form.change(() => api.change(kind, record.id, { archived: !record.archived }), onClose)}
            >
              {record.archived ? "Restore" : "Archive"}
            </button>
            <DeleteButton busy={form.busy} onDelete={() => form.change(() => api.remove(kind, record.id), onDeleted)} />
          </>
        )}
      </div>
    </>
  );
}

function ClientForm({ client, onClose }: { client?: Client; onClose: () => void }) {
  const { api } = useShared();
  const form = useChange();
  return (
    <Dialog title={client ? "Edit client" : "Add client"} onClose={onClose}>
      <form
        onSubmit={(event) => {
          const field = fieldsOf(event);
          const fields = { name: field("name"), contact: field("contact") };
          form.change(() => (client ? api.change("clients", client.id, fields) : api.add("clients", fields)), onClose);
        }}
      >
        <label>
          Name
          <input name="name" defaultValue={client?.name} maxLength={200} autoComplete="off" required />
        </label>
        <label>
          Contact (optional)
          <input name="contact" defaultValue={client?.contact} maxLength={200} autoComplete="off" />
        </label>
        <RecordButtons kind="clients" record={client} form={form} onClose={onClose} onDeleted={() => (location.hash = "clients")} />
      </form>
    </Dialog>
  );
}

export function ClientsPage({ item }: { item: string }) {
  const { catalog, manages } = useShared();
  const { range, entries } = useRecentTime();
  const [editing, setEditing] = useState(false);
  const own = (client: Client) => catalog.projects.filter((project) => project.clientId === client.id);
  const timeOf = (client: Client) => {
    const ids = own(client).map(({ id }) => id);
    return formatDuration(timeIn(entries.filter((entry) => ids.includes(entry.projectId ?? "")), range));
  };
  const whose = useWhoseTime("the last 30 days");
  const client = find(catalog.clients, item);
  if (item && !client) return <Missing to="clients" name="All clients" />;
  if (client) {
    return (
      <>
        <PageHead title={client.name} hint={whose} back={["clients", "All clients"]}>
          {manages && <button onClick={() => setEditing(true)}>Edit client</button>}
        </PageHead>
        <Facts
          facts={[
            ["Contact", client.contact || "None"],
            ["Last 30 days", timeOf(client)],
            ["Projects", String(own(client).length)],
            ["Status", client.archived ? <span className="badge">Archived</span> : <span className="badge good">Active</span>],
          ]}
        />
        <h2>Projects</h2>
        <ProjectTable projects={own(client)} />
        {editing && <ClientForm client={client} onClose={() => setEditing(false)} />}
      </>
    );
  }
  return (
    <>
      <PageHead title="Clients" hint={whose}>
        {manages && (
          <button className="primary" onClick={() => setEditing(true)}>
            <Icon name="add" /> Add client
          </button>
        )}
      </PageHead>
      <Listing
        items={catalog.clients}
        empty="No clients yet. Projects can also stand on their own."
        head={["Client", "Contact", "Projects", "Last 30 days"]}
        text={[2]}
        row={(one) => (
          <>
            <th scope="row">
              <To to={`clients/${one.id}`}>{one.name}</To>
            </th>
            <td>{one.contact || "None"}</td>
            <td>{own(one).length}</td>
            <td>{timeOf(one)}</td>
          </>
        )}
      />
      {editing && <ClientForm onClose={() => setEditing(false)} />}
    </>
  );
}

const PROJECT_HEAD = ["Project", "Repos and labels", "Open tasks", "Last 30 days"];

function useProjectRow() {
  const { catalog } = useShared();
  const { range, entries } = useRecentTime();
  return (project: Project) => (
    <>
      <th scope="row">
        <ProjectLink project={project} />
        {project.clientId && <span className="sub">{nameOf(catalog.clients, project.clientId)}</span>}
      </th>
      <td>
        {project.repos.length === 0
          ? <span className="muted">None</span>
          : <span className="sub">{project.repos.map(shortKey).join(", ")}</span>}
      </td>
      <td>{catalog.tasks.filter((task) => task.projectId === project.id && !task.archived && task.column !== "done").length}</td>
      <td>{formatDuration(timeIn(entries.filter((entry) => entry.projectId === project.id), range))}</td>
    </>
  );
}

function ProjectTable({ projects }: { projects: readonly Project[] }) {
  const row = useProjectRow();
  if (projects.length === 0) return <p className="muted">No projects yet.</p>;
  return (
    <Table stack head={PROJECT_HEAD} text={[2]}>
      {projects.map((project) => (
        <tr key={project.id}>{row(project)}</tr>
      ))}
    </Table>
  );
}

/** Repos whose time belongs to a project. Each belongs to one project at most. */
function useRepos(given: string[]) {
  const { known } = useShared();
  const [repos, setRepos] = useState(given);
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState("");
  /** Takes what is typed. Gives all of them, or undefined if it cannot be used. */
  const add = (): string[] | undefined => {
    if (!typed.trim()) return repos;
    const key = repoFrom(typed, known);
    if (!key || key.includes("@")) {
      setProblem("Use a name for this, not a web address.");
      return undefined;
    }
    setProblem("");
    setTyped("");
    const all = repos.includes(key) ? repos : [...repos, key];
    setRepos(all);
    return all;
  };
  return { repos, setRepos, typed, setTyped, problem, add };
}

function RepoField({ repos, setRepos, typed, setTyped, problem, add }: ReturnType<typeof useRepos>) {
  return (
    <div className="repos">
      <div className="labeled">
        <label htmlFor="project-repo">Repos and labels that belong to it</label>
        <Hint about="repos and labels">Time recorded there belongs to this project, and so does earlier time that has none.</Hint>
      </div>
      {repos.length > 0 && (
        <ul className="entry-list">
          {repos.map((repo) => (
            <li key={repo}>
              <span>{shortKey(repo)}</span>
              <button type="button" aria-label={`Remove ${shortKey(repo)}`} onClick={() => setRepos(repos.filter((one) => one !== repo))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="copy">
        <input
          id="project-repo"
          list="labels"
          value={typed}
          maxLength={500}
          placeholder="owner/repo"
          autoComplete="off"
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !typed.trim()) return;
            event.preventDefault();
            add();
          }}
        />
        <button type="button" onClick={add}>
          Add
        </button>
      </div>
      <Problem text={problem} />
    </div>
  );
}

function ProjectForm({ project, repos: given = [], onClose }: { project?: Project; repos?: string[]; onClose: () => void }) {
  const { api, catalog, now } = useShared();
  const form = useChange();
  const repos = useRepos(project?.repos ?? given);
  // Owners and admins see every project, so there is nothing to choose for them.
  const others = catalog.people.filter(({ id, active, manages }) => !manages && (active || project?.memberIds.includes(id)));
  const [membersOnly, setMembersOnly] = useState(project?.membersOnly ?? false);
  const [members, setMembers] = useState<ReadonlySet<string>>(new Set(project?.membersOnly ? project.memberIds : others.map(({ id }) => id)));
  const cents = rateAt(project, now);
  const [rate, setRate] = useState(cents ? String(cents / 100) : "");
  // Also when it has none now, since what it was worth before still counts.
  const hadRate = (project?.rates.length ?? 0) > 0;
  const newCents = Math.round(Number(rate) * 100);
  return (
    <Dialog title={project ? "Edit project" : "Add project"} onClose={onClose}>
      <form
        onSubmit={(event) => {
          const field = fieldsOf(event);
          // One that is typed but not added yet is meant too.
          const all = repos.add();
          if (!all) return;
          const fields = { name: field("name"), clientId: field("client") || null, repos: all, needsReview: field("review") === "on",
            ...(others.length > 0 && { membersOnly, memberIds: membersOnly ? [...members] : [] }),
            // The first rate counts for all time, since there is nothing for it to change.
            ...(newCents !== cents && { rate: { since: field("since") === "today" ? dayRange(new Date(now)).start : 0, cents: newCents } }),
          };
          const prefix = field("prefix");
          form.change(
            () =>
              project
                ? api.change("projects", project.id, fields)
                : api.add("projects", { ...fields, ...(prefix && { prefix }) }),
            onClose,
          );
        }}
      >
        <label>
          Name
          <input
            name="name"
            defaultValue={project?.name ?? (given[0] ? shortKey(given[0]).split("/").at(-1) : "")}
            maxLength={200}
            autoComplete="off"
            required
          />
        </label>
        <label>
          Client
          <select name="client" defaultValue={project?.clientId ?? ""}>
            <option value="">None</option>
            {choicesOf(catalog.clients, project?.clientId).map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {!project && (
          <label>
            Start of its task keys (optional)
            <input
              name="prefix"
              placeholder="BOOK, for keys such as BOOK-12"
              pattern="[A-Za-z][A-Za-z0-9]{1,7}"
              title="2 to 8 letters and numbers, starting with a letter"
              autoComplete="off"
            />
          </label>
        )}
        <RepoField {...repos} />
        <div className="pair">
          <label>
            Hourly rate ({catalog.currency})
            <input type="number" min="0" max="1000000" step="0.01" inputMode="decimal" value={rate} placeholder="None" onChange={(event) => setRate(event.target.value)} />
          </label>
          {hadRate && newCents !== cents && (
            <label>
              Counts for
              <select name="since" defaultValue="today">
                <option value="today">Time from today on</option>
                <option value="all">All time here</option>
              </select>
            </label>
          )}
        </div>
        {others.length > 0 && (
          <div className="repos">
            <label>
              Who can see it
              <select value={membersOnly ? "members" : "everyone"} onChange={(event) => setMembersOnly(event.target.value === "members")}>
                <option value="everyone">Everyone on this server</option>
                <option value="members">Owners, admins, and people you choose</option>
              </select>
            </label>
            {membersOnly &&
              others.map(({ id, name }) => (
                <label key={id} className="check">
                  <input
                    type="checkbox"
                    checked={members.has(id)}
                    onChange={(event) => {
                      const next = new Set(members);
                      if (event.target.checked) next.add(id);
                      else next.delete(id);
                      setMembers(next);
                    }}
                  />
                  <span>{name}</span>
                </label>
              ))}
            {membersOnly && (
              <p className="muted">
                Others do not see its name, tasks, or client, and time they record in its repos does not join it. Someone you
                take off still sees what their own time was for.
              </p>
            )}
          </div>
        )}
        <div className="check-hint">
          <label className="check">
            <input type="checkbox" name="review" defaultChecked={project?.needsReview} />
            <span>Time needs review</span>
          </label>
          <Hint about="review">
            People accept and submit each week of their time here, and an owner or admin looks it over. Left off, recorded time
            counts by itself.
          </Hint>
        </div>
        <RecordButtons kind="projects" record={project} form={form} onClose={onClose} onDeleted={() => (location.hash = "projects")} />
      </form>
    </Dialog>
  );
}

/** One repo recorded under several names, such as before and after it moved to GitHub. A person decides. */
function SameRepos({ matches, onMake }: { matches: readonly RepoMatch[]; onMake: (repos: string[]) => void }) {
  const { catalog, manages } = useShared();
  const { api, busy, problem, change } = useChange();
  // Without a project to join, there is something to decide only for someone who can make one.
  const shown = matches.filter(({ projectId }) => manages || projectId);
  if (shown.length === 0) return null;
  return (
    <>
      <h2>Probably the same repo</h2>
      <p className="muted">These start from the same commit. A fork does too, so check before you put them together.</p>
      <Problem text={problem} />
      <Table head={["Repos", ""]}>
        {shown.map(({ repos, projectId }) => {
          const project = find(catalog.projects, projectId ?? "");
          return (
            <tr key={repos.join(" ")}>
              <th scope="row">
                {repos.map((repo) => (
                  <span key={repo} className="line">
                    {shortKey(repo)}
                  </span>
                ))}
                {project && (
                  <span className="sub">
                    Matches a repo in <ProjectLink project={project} />
                    {!manages && ". Ask an owner or admin to add it there"}
                  </span>
                )}
              </th>
              <td>
                <div className="row-actions">
                  {manages && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        project ? change(() => api.change("projects", project.id, { repos: [...project.repos, ...repos] })) : onMake(repos)
                      }
                    >
                      {project ? `Add to ${project.name}` : "Make one project"}
                    </button>
                  )}
                  <button disabled={busy} onClick={() => change(() => api.keepApart(repos))}>
                    Keep apart
                  </button>
                </div>
              </td>
            </tr>
          );
        })}
      </Table>
    </>
  );
}

export function ProjectsPage({ item }: { item: string }) {
  const whose = useWhoseTime("the last 30 days");
  const { catalog, manages, known } = useShared();
  const row = useProjectRow();
  const [open, setOpen] = useState<{ project?: Project; repos?: string[] }>();
  const matches = useLoad("repo-matches", (api) => api.repoMatches())?.matches ?? [];
  const project = find(catalog.projects, item);
  if (item && !project) return <Missing to="projects" name="All projects" />;
  const form = open && <ProjectForm {...open} onClose={() => setOpen(undefined)} />;
  if (project) {
    return (
      <>
        <PageHead title={project.name} hint={whose} back={["projects", "All projects"]}>
          {manages && <button onClick={() => setOpen({ project })}>Edit project</button>}
        </PageHead>
        <ProjectDetails project={project} />
        {form}
      </>
    );
  }
  const taken = new Set(catalog.projects.flatMap(({ repos }) => repos));
  const matched = new Set(matches.flatMap(({ repos }) => repos));
  const loose = known.filter((key) => !taken.has(key) && !matched.has(key));
  return (
    <>
      <PageHead title="Projects" hint={whose}>
        {manages && (
          <button className="primary" onClick={() => setOpen({})}>
            <Icon name="add" /> Add project
          </button>
        )}
      </PageHead>
      <SameRepos matches={matches} onMake={(repos) => setOpen({ repos })} />
      <Listing items={catalog.projects} empty="No projects yet." head={PROJECT_HEAD} text={[2]} row={row} />
      {manages && loose.length > 0 && (
        <>
          <h2>In no project yet</h2>
          <p className="muted">Repos and labels you have time on lately.</p>
          <Table head={["Repo or label", ""]}>
            {loose.map((repo) => (
              <tr key={repo}>
                <th scope="row">{shortKey(repo)}</th>
                <td>
                  <div className="row-actions">
                    <button aria-label={`Make a project for ${shortKey(repo)}`} onClick={() => setOpen({ repos: [repo] })}>
                      Make a project
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        </>
      )}
      {form}
    </>
  );
}

function ProjectDetails({ project }: { project: Project }) {
  const { catalog, now } = useShared();
  const { range, entries } = useRecentTime();
  const [adding, setAdding] = useState(false);
  const monday = mondayText(new Date(now));
  const plans = useLoad(`plans:${monday}`, (api) => api.plans(monday, monday))?.plans.filter((plan) => plan.projectId === project.id) ?? [];
  const own = entries.filter((entry) => entry.projectId === project.id);
  const times = new Map(timeBy(own, range, (entry) => entry.personId).map(({ key, time }) => [key, time]));
  const tasks = catalog.tasks.filter((task) => task.projectId === project.id && !task.archived);
  const people = catalog.people.filter(
    ({ id }) => times.has(id) || plans.some((plan) => plan.personId === id) || tasks.some((task) => task.personId === id),
  );
  const client = find(catalog.clients, project.clientId);
  return (
    <>
      <Facts
        facts={[
          ["Client", client ? <To to={`clients/${client.id}`}>{client.name}</To> : "None"],
          ["Repos and labels", project.repos.map(shortKey).join(", ") || "None"],
          ["Last 30 days", formatDuration(timeIn(own, range))],
          ["Rate", rateAt(project, now) > 0 && `${moneyText(rateAt(project, now), catalog.currency)} an hour`],
          ["Review", project.needsReview && "Time needs review"],
          ["Access", project.membersOnly && "Only its members see it"],
          ["Status", project.archived ? <span className="badge">Archived</span> : <span className="badge good">Active</span>],
        ]}
      />
      <div className="section-head">
        <h2>Tasks</h2>
        <div className="group">
          <To to={`tasks/${project.id}`}>Open on the board</To>
          <button onClick={() => setAdding(true)}>Add task</button>
        </div>
      </div>
      {tasks.length > 0 ? <TaskTable tasks={tasks} /> : <p className="muted">No tasks yet.</p>}
      <h2>People</h2>
      {people.length === 0 ? (
        <p className="muted">No one has time, tasks, or planned hours here yet.</p>
      ) : (
        <Table stack head={["Person", "Last 30 days", "Planned this week"]}>
          {people.map(({ id }) => (
            <tr key={id}>
              <th scope="row">
                <PersonLink id={id} />
              </th>
              <td>{formatDuration(times.get(id) ?? 0)}</td>
              <td>{plans.find((plan) => plan.personId === id)?.hours ?? 0}h</td>
            </tr>
          ))}
        </Table>
      )}
      {adding && <TaskForm projectId={project.id} onClose={() => setAdding(false)} />}
    </>
  );
}
