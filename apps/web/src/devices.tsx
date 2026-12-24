import { useCallback, useEffect, useState } from "react";
import type { Api, Device } from "./api.js";
import { agoText, fullDate } from "./format.js";
import { Icon } from "./icons.js";
import { CopyText, Dialog, fieldsOf, Problem, useAction } from "./ui.js";

type Open = { kind: "add" } | { kind: "added"; device: Device; token: string } | { kind: "rename" | "remove"; device: Device };

export function DevicesPage({ api, now, onFail }: { api: Api; now: number; onFail: (error: unknown) => void }) {
  const [devices, setDevices] = useState<Device[]>();
  const [open, setOpen] = useState<Open>();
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
      <div className="page-head">
        <h1>Devices</h1>
        <button className="primary" onClick={() => setOpen({ kind: "add" })}>
          <Icon name="add" /> Add device
        </button>
      </div>
      <p className="muted">
        VS Code and the command line send your time here. Each one needs its own device. You do not need one for this web
        app. A script can use a device's token too: see the <a href="/docs/" target="_blank" rel="noreferrer">API docs</a>.
      </p>
      <Problem text={list.problem} />
      {!open && <Problem text={form.problem} />}
      {devices?.length === 0 && <p className="empty">No devices yet. Add one to start recording time.</p>}
      {devices && devices.length > 0 && (
        <div className="scroll framed">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Last connected</th>
                <th>Added</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {devices.map((device) => (
                <tr key={device.id}>
                  <th scope="row">{device.name}</th>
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
            </tbody>
          </table>
        </div>
      )}

      {(open?.kind === "add" || open?.kind === "rename") && (
        <Dialog
          key={open.kind}
          title={open.kind === "add" ? "Add device" : "Rename device"}
          onClose={() => setOpen(undefined)}
        >
          <form
            onSubmit={(event) => {
              const name = fieldsOf(event)("name");
              change(async () => {
                if (open.kind === "add") return { kind: "added", ...(await api.addDevice(name)) };
                await api.renameDevice(open.device.id, name);
              });
            }}
          >
            <label>
              Name
              <input
                name="name"
                defaultValue={open.kind === "rename" ? open.device.name : ""}
                placeholder="Laptop, VS Code"
                maxLength={100}
                autoComplete="off"
                required
              />
            </label>
            <Problem text={form.problem} />
            <div className="buttons">
              <button className="primary" disabled={form.busy}>
                {open.kind === "add" ? "Add device" : "Save"}
              </button>
            </div>
          </form>
        </Dialog>
      )}
      {open?.kind === "added" && (
        <Dialog key="added" title={`Connect ${open.device.name}`} closeName="Done" onClose={() => setOpen(undefined)}>
          <div className="options">
            <p>This token is shown only once, so copy it now.</p>
            <CopyText label="Device token" value={open.token} />
            <p>
              <strong>VS Code:</strong> run <em>Tymora: Connect to Server</em> from the Command Palette and paste it.
            </p>
            <p>
              <strong>Command line:</strong> run <code>tymora connect {location.origin}</code> and paste it.
            </p>
          </div>
        </Dialog>
      )}
      {open?.kind === "remove" && (
        <Dialog key="remove" title={`Remove ${open.device.name}?`} closeName="Cancel" onClose={() => setOpen(undefined)}>
          <div className="options">
            <p>
              It can no longer send time, and connecting it again needs a new token. Time it already sent stays in your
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
