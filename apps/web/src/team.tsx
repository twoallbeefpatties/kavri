import { useCallback, useEffect, useState } from "react";
import type { Api, Me, Person } from "./api.js";
import { Icon } from "./icons.js";
import { To } from "./shared.js";
import { CopyText, Dialog, fieldsOf, Problem, useAction } from "./ui.js";

const STATUS = { invited: "Invited", active: "Active", disabled: "Turned off" };
type Open = { kind: "add" } | { kind: "link"; person: Person; link: string } | { kind: "off" | "two-factor"; person: Person };

const RoleOptions = () => (
  <>
    <option value="user">User</option>
    <option value="owner">Owner</option>
  </>
);

export function TeamPage({ api, me, onFail }: { api: Api; me: Me; onFail: (error: unknown) => void }) {
  const [people, setPeople] = useState<Person[]>();
  const [open, setOpen] = useState<Open>();
  const list = useAction(onFail);
  const form = useAction(onFail);
  const fetchList = list.run;
  const load = useCallback(() => fetchList(async () => setPeople((await api.people()).people)), [api, fetchList]);
  useEffect(() => void load(), [load]);

  const change = (work: () => Promise<Open | void>) =>
    void form.run(async () => {
      setOpen((await work()) ?? undefined);
      await load();
    });
  const set = (person: Person, changes: { role?: string; disabled?: boolean }) =>
    change(() => api.changePerson(person.id, changes).then(() => undefined));

  return (
    <>
      <div className="page-head">
        <h1>Team</h1>
        <button className="primary" onClick={() => setOpen({ kind: "add" })}>
          <Icon name="add" /> Add person
        </button>
      </div>
      <p className="muted">Everyone has their own time and devices. Owners see someone's time only on projects that need review, once that person submits it.</p>
      <Problem text={list.problem} />
      {!open && <Problem text={form.problem} />}
      {people && (
        <div className="scroll framed">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <th>Role</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {people.map((person) => (
                <tr key={person.id} className={person.status === "disabled" ? "off-row" : ""}>
                  <th scope="row">
                    <To to={`dashboards/${person.id}`}>{person.name}</To>
                    {person.id === me.id && " (you)"}
                    <span className="sub">{person.email}</span>
                  </th>
                  <td>
                    {STATUS[person.status]}
                    {person.twoFactor && <span className="sub">Two-factor on</span>}
                  </td>
                  <td>
                    {person.id === me.id ? (
                      person.role === "owner" ? "Owner" : "User"
                    ) : (
                      <select
                        aria-label={`Role of ${person.name}`}
                        value={person.role}
                        disabled={form.busy}
                        onChange={(event) => set(person, { role: event.target.value })}
                      >
                        <RoleOptions />
                      </select>
                    )}
                  </td>
                  <td>
                    {person.id !== me.id && (
                      <div className="row-actions">
                        {person.status !== "disabled" && (
                          <button
                            disabled={form.busy}
                            onClick={() => change(async () => ({ kind: "link", ...(await api.newLink(person.id)) }))}
                          >
                            {person.status === "invited" ? "New link" : "Reset password"}
                          </button>
                        )}
                        {person.twoFactor && (
                          <button onClick={() => setOpen({ kind: "two-factor", person })}>Lost phone</button>
                        )}
                        {person.status === "disabled" ? (
                          <button disabled={form.busy} onClick={() => set(person, { disabled: false })}>
                            Turn on
                          </button>
                        ) : (
                          <button className="danger" onClick={() => setOpen({ kind: "off", person })}>
                            Turn off
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted footnote">
        <strong>User:</strong> tracks their own time. <strong>Owner:</strong> also manages people, clients, projects, and plans, reviews time, and decides on time off.
      </p>

      {open?.kind === "add" && (
        <Dialog key="add" title="Add person" onClose={() => setOpen(undefined)}>
          <form
            onSubmit={(event) => {
              const field = fieldsOf(event);
              const person = { name: field("name"), email: field("email"), role: field("role") };
              change(async () => ({ kind: "link", ...(await api.addPerson(person)) }));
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
            <label>
              Role
              <select name="role" defaultValue="user">
                <RoleOptions />
              </select>
            </label>
            <Problem text={form.problem} />
            <div className="buttons">
              <button className="primary" disabled={form.busy}>
                Add and get link
              </button>
            </div>
          </form>
        </Dialog>
      )}
      {open?.kind === "link" && (
        <Dialog key="link" title={`Link for ${open.person.name}`} closeName="Done" onClose={() => setOpen(undefined)}>
          <div className="options">
            <p>
              Send this to {open.person.name} yourself, since Tymora does not send email. They use it to choose their
              password. It works once, for {open.person.status === "invited" ? "7 days" : "1 day"}.
            </p>
            <CopyText label="Password link" value={`${location.origin}/#join=${open.link}`} />
            {/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && (
              <p className="muted">
                This address only works on this computer. Others need the address they use to reach the server.
              </p>
            )}
          </div>
        </Dialog>
      )}
      {open?.kind === "two-factor" && (
        <Dialog key="two-factor" title={`Turn off two-factor for ${open.person.name}?`} closeName="Cancel" onClose={() => setOpen(undefined)}>
          <div className="options">
            <p>
              They will sign in with only their password, until they set up two-factor again. Make sure that it is really{" "}
              {open.person.name} who asked.
            </p>
            <Problem text={form.problem} />
            <div className="buttons">
              <button className="danger" disabled={form.busy} onClick={() => change(() => api.stopTwoFactorOf(open.person.id).then(() => undefined))}>
                Turn off two-factor
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {open?.kind === "off" && (
        <Dialog key="off" title={`Turn off ${open.person.name}'s account?`} closeName="Cancel" onClose={() => setOpen(undefined)}>
          <div className="options">
            <p>They are signed out and their devices stop connecting. Their time is kept, and you can turn it back on.</p>
            <Problem text={form.problem} />
            <div className="buttons">
              <button className="danger" disabled={form.busy} onClick={() => set(open.person, { disabled: true })}>
                Turn off account
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
