import { useState } from "react";
import { RefusedError, type Person, type PersonChange } from "./api.js";
import { dateAndClock, fullDate } from "./format.js";
import { Icon } from "./icons.js";
import { DeleteButton, Missing, PageHead, Table, To, useChange, useLoad, useShared } from "./shared.js";
import { CopyText, Dialog, fieldsOf, Heading, Problem } from "./ui.js";
import { roleName } from "./work.js";

const STATUS = { invited: "Invited", active: "Active", disabled: "Turned off" };
/** With fewer people than this, a search is only in the way. */
const SEARCH_FROM = 8;

export const TeamPage = ({ item }: { item: string }) => (item ? <PersonPage id={item} /> : <People />);

/** Only an owner may hand out the roles that can do more. */
function RoleField({ role = "user" }: { role?: string }) {
  const owns = useShared().me.permissions.includes("server.manage");
  const roles = owns ? ["user", "admin", "owner"] : ["user"];
  return (
    <label>
      Role
      <select name="role" defaultValue={role} disabled={roles.length === 1}>
        {roles.map((one) => (
          <option key={one} value={one}>
            {roleName(one)}
          </option>
        ))}
      </select>
      {roles.length === 1 && <span className="sub">Only an owner can make someone an admin.</span>}
    </label>
  );
}

function People() {
  const { me } = useShared();
  const people = useLoad("people", (api) => api.people())?.people;
  const changes = useLoad("people-changes", (api) => api.peopleChanges())?.changes;
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const [link, setLink] = useState<{ person: Person; link: string }>();
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = people?.filter(({ name, email, role }) => words.every((word) => `${name} ${email} ${roleName(role)}`.toLowerCase().includes(word)));

  return (
    <>
      <PageHead
        title="Team"
        hint={
          <>
            <span className="line">
              Everyone has their own time and devices. Owners and admins see someone's time only once they submit it on a project that needs review.
            </span>
            <span className="line">
              <strong>User:</strong> tracks their own time.
            </span>
            <span className="line">
              <strong>Admin:</strong> also manages users, clients, projects, and plans, and reviews time.
            </span>
            <span className="line">
              <strong>Owner:</strong> also manages admins, other owners, and the server itself.
            </span>
          </>
        }
      >
        <button className="primary" onClick={() => setAdding(true)}>
          <Icon name="add" /> Add person
        </button>
      </PageHead>
      {people && people.length >= SEARCH_FROM && (
        <div className="board-bar" role="search">
          <input type="search" aria-label="Find people" placeholder="Name, email, or role…" value={text} maxLength={200} onChange={(event) => setText(event.target.value)} />
        </div>
      )}
      {shown?.length === 0 && <p className="empty">No one matches.</p>}
      {shown && shown.length > 0 && (
        <Table stack head={["Name", "Role", "Status", ""]} text={[2, 3]}>
          {shown.map((person) => (
            <tr key={person.id} className={person.status === "disabled" ? "off-row" : ""}>
              <th scope="row">
                <To to={`team/${person.id}`}>{person.name}</To>
                {person.id === me.id && " (you)"}
                <span className="sub">{person.email}</span>
              </th>
              <td>{roleName(person.role)}</td>
              <td>
                {STATUS[person.status]}
                {person.twoFactor && <span className="sub">Two-factor on</span>}
              </td>
              <td>
                <div className="row-actions">
                  <button onClick={() => (location.hash = `team/${person.id}`)} aria-label={`${person.mayChange ? "Manage" : "View"} ${person.name}`}>
                    {person.mayChange ? "Manage" : "View"}
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </Table>
      )}
      {changes && changes.length > 0 && (
        <details>
          <summary>What was changed ({changes.length})</summary>
          <Changes changes={changes} named />
        </details>
      )}

      {adding && <AddPerson onClose={() => setAdding(false)} onAdded={setLink} />}
      {link && <LinkDialog {...link} onClose={() => setLink(undefined)} />}
    </>
  );
}

function AddPerson({ onClose, onAdded }: { onClose: () => void; onAdded: (added: { person: Person; link: string }) => void }) {
  const { api, busy, problem, change } = useChange();
  return (
    <Dialog title="Add person" onClose={onClose}>
      <form
        onSubmit={(event) => {
          const field = fieldsOf(event);
          const person = { name: field("name"), email: field("email"), role: field("role") || "user" };
          change(async () => onAdded(await api.addPerson(person)), onClose);
        }}
      >
        <label>
          Name
          <input name="name" maxLength={100} autoComplete="off" required />
        </label>
        <label>
          Email
          <input name="email" type="email" maxLength={254} autoComplete="off" required />
        </label>
        <RoleField />
        <Problem text={problem} />
        <div className="buttons">
          <button className="primary" disabled={busy}>
            Add and get link
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function LinkDialog({ person, link, onClose }: { person: Person; link: string; onClose: () => void }) {
  return (
    <Dialog title={`Link for ${person.name}`} closeName="Done" onClose={onClose}>
      <div className="options">
        <p>
          Send this to {person.name} yourself, since Kavri does not send email. They use it to choose their password. It
          works once, for {person.status === "invited" ? "7 days" : "1 day"}.
        </p>
        <CopyText label="Password link" value={`${location.origin}/#join=${link}`} />
        {/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && (
          <p className="muted">This address only works on this computer. Others need the address they use to reach the server.</p>
        )}
      </div>
    </Dialog>
  );
}

type Asking = { kind: "sign-out" | "two-factor" | "off" | "delete" } | { kind: "device"; id: string; name: string };

/** Everything about one account, in one place. */
function PersonPage({ id }: { id: string }) {
  const { me, tell } = useShared();
  const details = useLoad(`person:${id}`, (api) => api.person(id).catch((error: unknown) => (isMissing(error) ? null : Promise.reject(error))));
  const { api, busy, problem, change } = useChange();
  const [asking, setAsking] = useState<Asking>();
  const [link, setLink] = useState<{ person: Person; link: string }>();
  if (details === undefined) return <p className="muted">Loading…</p>;
  if (details === null) return <Missing to="team" name="Everyone" />;

  const { person, devices, changes } = details;
  const { name, status, mayChange } = person;
  const done = (text: string) => () => {
    setAsking(undefined);
    tell(text);
  };
  const ask = (() => {
    switch (asking?.kind) {
      case "sign-out":
        return {
          title: `Sign out ${name} everywhere?`,
          text: "Every browser they use has to sign in again, and an unused password link stops working. Their devices keep recording.",
          button: "Sign out everywhere",
          run: () => change(() => api.signOutPerson(id), done(`Signed out ${name}`)),
        };
      case "two-factor":
        return {
          title: `Turn off two-factor for ${name}?`,
          text: `They will sign in with only their password, until they set up two-factor again. Make sure that it is really ${name} who asked.`,
          button: "Turn off two-factor",
          run: () => change(() => api.stopTwoFactorOf(id), done("Turned off two-factor")),
        };
      case "off":
        return {
          title: `Turn off ${name}'s account?`,
          text: "They are signed out and their devices stop connecting. Their time is kept, and you can turn it back on.",
          button: "Turn off account",
          run: () => change(() => api.changePerson(id, { disabled: true }), done(`Turned off ${name}'s account`)),
        };
      case "device":
        return {
          title: `Remove ${asking.name}?`,
          text: `It can no longer connect as ${name}, and has to be added again to record. Time it recorded stays.`,
          button: "Remove device",
          run: () => change(() => api.removeDeviceOf(id, asking.id), done(`Removed ${asking.name}`)),
        };
      default:
        return undefined;
    }
  })();

  return (
    <>
      <PageHead title={name} back={["team", "Everyone"]} />
      <p className="intro">
        {roleName(person.role)} · {STATUS[status]} · Added {fullDate.format(person.createdAt)} · <To to={`dashboards/${id}`}>Time, tasks, and plans</To>
      </p>
      {!mayChange && (
        <p className="notice">
          {id === me.id ? (
            <>
              This is you. Change your name, password, and two-factor in <To to="profile">My profile</To>. Only another owner can change your role.
            </>
          ) : (
            "Only an owner can change owners and admins."
          )}
        </p>
      )}
      {!ask && <Problem text={problem} />}

      {mayChange && <AccountCard person={person} />}
      {mayChange && (
        <section className="card">
          <Heading title="Signing in" hint="You never see their password. They choose it with a link that you send them." />
          <p className="muted">{status === "invited" ? "They have not chosen a password yet." : `Two-factor is ${person.twoFactor ? "on" : "off"}.`}</p>
          <div className="buttons">
            {status !== "disabled" && (
              <button disabled={busy} onClick={() => change(async () => setLink(await api.newLink(id)))}>
                {status === "invited" ? "New link" : "Reset password"}
              </button>
            )}
            {status === "active" && <button onClick={() => setAsking({ kind: "sign-out" })}>Sign out everywhere</button>}
            {person.twoFactor && <button onClick={() => setAsking({ kind: "two-factor" })}>Lost phone</button>}
          </div>
        </section>
      )}
      <ProjectsCard key={person.role} person={person} />
      <section className="card">
        <h2>Devices</h2>
        {devices.length === 0 ? (
          <p className="muted">None. People add their own.</p>
        ) : (
          <ul className="plain-list">
            {devices.map((device) => (
              <li key={device.id}>
                <span>
                  {device.name}
                  <span className="sub">Added {fullDate.format(device.createdAt)}</span>
                </span>
                {mayChange && (
                  <button className="danger" aria-label={`Remove ${device.name}`} onClick={() => setAsking({ kind: "device", id: device.id, name: device.name })}>
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {mayChange && (
        <section className="card">
          <h2>{status === "disabled" ? "Turned off" : "Leaving"}</h2>
          <p className="muted">
            {status === "invited"
              ? "They never joined, so they can be deleted. Planned hours go too, and their tasks are left without a person."
              : status === "disabled"
                ? "They cannot sign in, and their devices cannot connect. Their time is kept, unless you delete them."
                : "Turning off an account signs them out and stops their devices. Their time is kept, and you can turn it back on."}
          </p>
          <div className="buttons">
            {status === "invited" ? (
              <DeleteButton
                busy={busy}
                onDelete={() =>
                  change(async () => {
                    await api.deletePerson(id);
                    location.hash = "team";
                  }, done(`Deleted ${name}`))
                }
              />
            ) : status === "disabled" ? (
              <>
                <button disabled={busy} onClick={() => change(() => api.changePerson(id, { disabled: false }), done(`Turned on ${name}'s account`))}>
                  Turn on account
                </button>
                {me.permissions.includes("server.manage") && (
                  <button className="danger" onClick={() => setAsking({ kind: "delete" })}>
                    Delete person and their time
                  </button>
                )}
              </>
            ) : (
              <button className="danger" onClick={() => setAsking({ kind: "off" })}>
                Turn off account
              </button>
            )}
          </div>
        </section>
      )}
      {changes.length > 0 && (
        <section className="card">
          <h2>What was changed</h2>
          <Changes changes={changes} />
        </section>
      )}

      {link && <LinkDialog {...link} onClose={() => setLink(undefined)} />}
      {asking?.kind === "delete" && (
        <DeletePerson
          name={name}
          busy={busy}
          problem={problem}
          onClose={() => setAsking(undefined)}
          onDelete={() =>
            change(async () => {
              await api.deletePerson(id);
              location.hash = "team";
            }, done(`Deleted ${name}`))
          }
        />
      )}
      {ask && (
        <Dialog title={ask.title} closeName="Cancel" onClose={() => setAsking(undefined)}>
          <div className="options">
            <p>{ask.text}</p>
            <Problem text={problem} />
            <div className="buttons">
              <button className="danger" disabled={busy} onClick={ask.run}>
                {ask.button}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}

/** Asks for the name, since this takes everything someone recorded and nothing brings it back. */
function DeletePerson(props: { name: string; busy: boolean; problem: string; onClose: () => void; onDelete: () => void }) {
  const { name, busy, problem, onClose, onDelete } = props;
  const [typed, setTyped] = useState("");
  return (
    <Dialog title={`Delete ${name} for good?`} closeName="Cancel" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onDelete();
        }}
      >
        <p>
          This deletes their account and everything in it: time, notes, commits, devices, planned hours, and weeks they submitted, reviewed ones
          too. That time leaves your reports and project totals. It cannot be undone.
        </p>
        <p className="muted">
          Their tasks stay, without a person. What was changed on accounts still shows their name. Backups made earlier hold everything until they
          are replaced.
        </p>
        <label>
          Type {name} to confirm
          <input value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
        </label>
        <Problem text={problem} />
        <div className="buttons">
          <button className="danger" disabled={busy || typed.trim() !== name.trim()}>
            Delete for good
          </button>
        </div>
      </form>
    </Dialog>
  );
}

const isMissing = (error: unknown) => error instanceof RefusedError && error.code === "no_person";

function AccountCard({ person }: { person: Person }) {
  const { tell } = useShared();
  const { api, busy, problem, change } = useChange();
  return (
    <section className="card">
      <h2>Account</h2>
      <form
        className="fields"
        onSubmit={(event) => {
          const field = fieldsOf(event);
          const next = { name: field("name").trim(), email: field("email").trim(), role: field("role") || person.role };
          // Only what is different, so two people changing the same account do not undo each other.
          const changes = Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== person[key as keyof typeof next]));
          if (Object.keys(changes).length > 0) change(() => api.changePerson(person.id, changes), () => tell("Saved"));
        }}
      >
        <label>
          Name
          <input name="name" defaultValue={person.name} maxLength={100} autoComplete="off" required />
        </label>
        <label>
          Email
          <input name="email" type="email" defaultValue={person.email} maxLength={254} autoComplete="off" required />
          <span className="sub">They sign in with it.</span>
        </label>
        <RoleField role={person.role} />
        <Problem text={problem} />
        <button disabled={busy}>Save</button>
      </form>
    </section>
  );
}

/** Which of the projects kept to their members someone is on. Everyone sees the others. */
function ProjectsCard({ person }: { person: Person }) {
  const { catalog, tell } = useShared();
  const { api, busy, problem, change } = useChange();
  const projects = catalog.projects.filter(({ membersOnly, archived }) => membersOnly && !archived);
  const on = projects.filter(({ memberIds }) => memberIds.includes(person.id)).map(({ id }) => id);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set(on));
  const same = chosen.size === on.length && on.every((id) => chosen.has(id));
  const seesAll = person.role !== "user";
  return (
    <section className="card">
      <h2>Projects</h2>
      <p className="muted">
        {seesAll
          ? "Owners and admins see every project."
          : projects.length === 0
            ? "Everyone sees every project. To change that, edit a project and choose who can see it."
            : "These are kept to their members. Everyone sees the others."}
      </p>
      {!seesAll && projects.length > 0 && (
        <div className="fields">
          {projects.map(({ id, name }) => (
            <label key={id} className="check">
              <input
                type="checkbox"
                checked={chosen.has(id)}
                disabled={!person.mayChange}
                onChange={(event) => {
                  const next = new Set(chosen);
                  if (event.target.checked) next.add(id);
                  else next.delete(id);
                  setChosen(next);
                }}
              />
              <span>{name}</span>
            </label>
          ))}
          <Problem text={problem} />
          {person.mayChange && (
            <button
              disabled={busy || same}
              onClick={() => {
                // Archived projects are not on screen, so they stay as they are.
                const hidden = catalog.projects.filter(({ membersOnly, archived, memberIds }) => membersOnly && archived && memberIds.includes(person.id));
                change(() => api.setProjectsOf(person.id, [...chosen, ...hidden.map(({ id }) => id)]), () => tell("Saved"));
              }}
            >
              Save projects
            </button>
          )}
        </div>
      )}
    </section>
  );
}

const whose = (person: string) => (person === "them" ? "their" : `${person}'s`);
const SAID: Record<string, (person: string, detail: string) => string> = {
  added: (person, role) => `added ${person} as ${roleName(role)}`,
  name: (person, before) => person === "them" ? `changed their name, which was ${before}` : `renamed ${before} to ${person}`,
  email: (person) => `changed ${whose(person)} email`,
  role: (person, role) => `made ${person} ${role === "user" ? "a User" : `an ${roleName(role)}`}`,
  off: (person) => `turned off ${whose(person)} account`,
  on: (person) => `turned on ${whose(person)} account`,
  link: (person) => `made a password link for ${person}`,
  two_factor_off: (person) => `turned off two-factor for ${person}`,
  signed_out: (person) => `signed out ${person} everywhere`,
  device_removed: (person, device) => `removed ${whose(person)} device ${device}`,
  projects: (person) => `changed ${whose(person)} projects`,
  deleted: (person, what) => (what === "time" ? `deleted ${person} and all their time` : `deleted ${person}, who never joined`),
};

function Changes({ changes, named = false }: { changes: readonly PersonChange[]; named?: boolean }) {
  return (
    <ul className="changes">
      {changes.map(({ id, at, byName, personName, action, detail }) => (
        <li key={id}>
          <span className="muted">{dateAndClock.format(at)}</span>
          <span>
            {byName} {SAID[action]?.(named ? personName : "them", detail) ?? action}
          </span>
        </li>
      ))}
    </ul>
  );
}
