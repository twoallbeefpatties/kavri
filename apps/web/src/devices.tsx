import { releasePage } from "@kavri/core";
import { useCallback, useEffect, useState } from "react";
import type { Api, Device } from "./api.js";
import { agoText, fullDate } from "./format.js";
import { Icon } from "./icons.js";
import { Empty, PageHead, Table } from "./shared.js";
import { CopyText, Dialog, fieldsOf, Problem, useAction } from "./ui.js";

type For = "vscode" | "browser" | "cli" | "script" | "agent";
type Open = { kind: "add" } | { kind: "added"; device: Device; token: string } | { kind: "rename" | "remove"; device: Device };

export function DevicesPage({ api, now, release, onFail }: { api: Api; now: number; release: string | null; onFail: (error: unknown) => void }) {
  const [devices, setDevices] = useState<Device[]>();
  const [open, setOpen] = useState<Open>();
  const [what, setWhat] = useState<For>("vscode");
  const forAgent = what === "agent";
  /** The rest sign in by themselves, so there is nothing to make here. */
  const takesToken = forAgent || what === "script";
  const list = useAction(onFail);
  const form = useAction(onFail);
  const fetchList = list.run;
  const load = useCallback(() => fetchList(async () => setDevices((await api.devices()).devices)), [api, fetchList]);
  useEffect(() => void load(), [load]);

  const change = (work: () => Promise<Open | void>) =>
    void form.run(async () => {
      setOpen((await work()) ?? undefined);
      await load();
    });

  return (
    <>
      <PageHead
        title="Devices"
        hint="VS Code, the command line, and the browser extension each connect as a device, when you sign in there. This web app needs none."
      >
        <button className="primary" onClick={() => {
            setWhat("vscode");
            setOpen({ kind: "add" });
          }}>
          <Icon name="add" /> Add device
        </button>
      </PageHead>
      <Problem text={list.problem} />
      {!open && <Problem text={form.problem} />}
      {devices?.length === 0 && <Empty>No devices yet. Add one to start recording time.</Empty>}
      {devices && devices.length > 0 && (
        <Table stack head={["Name", "Last connected", "Added", ""]} text={[2, 3]}>
              {devices.map((device) => (
                <tr key={device.id}>
                  <th scope="row">
                    {device.name}
                    {device.agent && (
                      <span className="sub">
                        AI agent{device.agent.forPerson && ", may use your timer"}, {device.agent.expiresAt > now ? "until" : "ended"} {fullDate.format(device.agent.expiresAt)}
                      </span>
                    )}
                  </th>
                  <td>{device.lastSeenAt === null ? "Not yet" : agoText(device.lastSeenAt, Math.max(now, device.lastSeenAt))}</td>
                  <td>{fullDate.format(device.createdAt)}</td>
                  <td>
                    <div className="row-actions">
                      <button onClick={() => setOpen({ kind: "rename", device })}>Rename</button>
                      <button className="danger" onClick={() => setOpen({ kind: "remove", device })}>
                        Remove
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
        </Table>
      )}

      <p className="muted footnote">
        {release && (
          <>
            Get the extensions and the <code>kavri</code> command from{" "}
            <a href={releasePage(release)} target="_blank" rel="noreferrer">
              the page of version {release}
            </a>
            .{" "}
          </>
        )}
        For scripts, see the{" "}
        <a href="/docs/" target="_blank" rel="noreferrer">
          API docs
        </a>
        .
      </p>

      {(open?.kind === "add" || open?.kind === "rename") && (
        <Dialog
          key={open.kind}
          title={open.kind === "add" ? "Add device" : "Rename device"}
          onClose={() => setOpen(undefined)}
        >
          <form
            onSubmit={(event) => {
              const field = fieldsOf(event);
              const name = field("name");
              const agent = forAgent ? { forPerson: field("forPerson") !== "", days: Number(field("days")) } : undefined;
              change(async () => {
                if (open.kind === "add") return { kind: "added", ...(await api.addDevice(name, agent)) };
                await api.renameDevice(open.device.id, name);
              });
            }}
          >
            {open.kind === "add" && (
              <label>
                For
                <select value={what} onChange={(event) => setWhat(event.target.value as For)}>
                  <option value="vscode">VS Code</option>
                  <option value="browser">A browser</option>
                  <option value="cli">The command line</option>
                  <option value="script">A script</option>
                  <option value="agent">An AI agent</option>
                </select>
              </label>
            )}
            {open.kind === "add" && !takesToken && <HowTo what={what} />}
            {(open.kind === "rename" || takesToken) && (
            <label>
              Name
              <input
                name="name"
                defaultValue={open.kind === "rename" ? open.device.name : ""}
                placeholder={open.kind !== "add" ? "Laptop, VS Code" : forAgent ? "claude" : "Nightly report"}
                maxLength={100}
                autoComplete="off"
                required
              />
            </label>
            )}
            {open.kind === "add" && forAgent && (
              <>
                <p className="muted">
                  It can read your last 35 days, and record its own time under this name, apart from yours. It cannot change or delete anything.
                </p>
                <label>
                  Stops working after
                  <select name="days" defaultValue="90">
                    <option value="30">30 days</option>
                    <option value="90">90 days</option>
                    <option value="365">1 year</option>
                  </select>
                </label>
                <label className="check">
                  <input type="checkbox" name="forPerson" />
                  <span>
                    May use your timer
                    <span className="sub">It can start and stop your own timer, and add notes as you, when you ask it to.</span>
                  </span>
                </label>
              </>
            )}
            <Problem text={form.problem} />
            {(open.kind === "rename" || takesToken) && (
              <div className="buttons">
                <button className="primary" disabled={form.busy}>
                  {open.kind === "rename" ? "Save" : "Add device"}
                </button>
              </div>
            )}
          </form>
        </Dialog>
      )}
      {open?.kind === "added" && (
        <Dialog key="added" title={`Connect ${open.device.name}`} closeName="Done" onClose={() => setOpen(undefined)}>
          <div className="options">
            <p>This token is shown only once, so copy it now.</p>
            <CopyText label="Device token" value={open.token} />
            {open.device.agent ? (
              <>
                <p>
                  The agent runs <code>kavri mcp</code>, so the <code>kavri</code> command has to be on its computer. For Claude Code, run this there:
                </p>
                <CopyText label="Command for Claude Code" value={`claude mcp add kavri --env KAVRI_URL=${location.origin} --env KAVRI_TOKEN=${open.token} -- kavri mcp`} />
                <p>
                  Other agents take the same command, with <code>KAVRI_URL</code> and <code>KAVRI_TOKEN</code> set.
                </p>
              </>
            ) : (
              <p>
                Give it to the script as <code>KAVRI_TOKEN</code>, with <code>KAVRI_URL</code> set to <code>{location.origin}</code>. Anyone who has it can add time as you.
              </p>
            )}
          </div>
        </Dialog>
      )}
      {open?.kind === "remove" && (
        <Dialog key="remove" title={`Remove ${open.device.name}?`} closeName="Cancel" onClose={() => setOpen(undefined)}>
          <div className="options">
            <p>
              It can no longer send time, and has to sign in again to connect. Time it already sent stays in your
              timesheet.
            </p>
            <Problem text={form.problem} />
            <div className="buttons">
              <button className="danger" disabled={form.busy} onClick={() => change(() => api.removeDevice(open.device.id).then(() => undefined))}>
                Remove device
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}

/** Apps connect when the person signs in there, so this only shows the way. */
function HowTo({ what }: { what: For }) {
  if (what === "vscode") {
    return (
      <>
        <p>With the Kavri extension installed, this opens VS Code, which brings you back here to allow it.</p>
        <div className="buttons">
          <a className="button primary" href={`vscode://kavri.kavri-vscode/connect?${new URLSearchParams({ url: location.origin })}`}>
            Open VS Code
          </a>
        </div>
        <p className="muted">
          Or run <em>Kavri: Sign In</em> there.
        </p>
      </>
    );
  }
  return what === "browser" ? (
    <>
      <p>Click the Kavri button in that browser, choose to connect, and enter this address. Its sign-in page opens there.</p>
      <CopyText label="Server address" value={location.origin} />
    </>
  ) : (
    <>
      <p>Run this, then sign in on the page that it shows.</p>
      <CopyText label="Command" value={`kavri connect ${location.origin}`} />
    </>
  );
}
