import { useEffect, useState } from "react";
import type { Api, Me } from "./api.js";
import { Screen } from "./screen.js";
import { fieldsOf, Problem, useAction } from "./ui.js";

/** A device opened this page to be connected. The person is signed in by now, with everything their account asks for. */
export function Connect({ api, me, code, onFail, onClose, onSwitch }: { api: Api; me: Me; code: string; onFail: (error: unknown) => void; onClose: () => void; onSwitch: () => void }) {
  const { busy, problem, run } = useAction(onFail);
  const [device, setDevice] = useState<string>();
  const [done, setDone] = useState<"allowed" | "refused">();
  useEffect(() => void run(async () => setDevice((await api.deviceRequest(code)).name)), [api, code, run]);
  const open = (
    <button className="link" onClick={onClose}>
      Open Kavri
    </button>
  );
  if (done) {
    return (
      <Screen title={done === "allowed" ? "Connected" : "Refused"}>
        <p className="muted">{done === "allowed" ? "Go back to where you came from. You can close this tab." : "Nothing was connected. If you did not start this, nobody got in."}</p>
        {open}
      </Screen>
    );
  }
  if (device === undefined) {
    return (
      <Screen title="Connect a device">
        <Problem text={problem} />
        {problem && open}
      </Screen>
    );
  }
  const answer = (allow: boolean, name?: string) =>
    void run(async () => {
      await api.answerDevice(code, allow, name);
      setDone(allow ? "allowed" : "refused");
    });
  return (
    <Screen title="Connect this device?">
      <form
        className="fields"
        onSubmit={(event) => {
          const field = fieldsOf(event);
          answer(true, field("name").trim());
        }}
      >
        <p>
          Signed in as <strong>{me.name}</strong>.{" "}
          <button type="button" className="link" onClick={onSwitch}>
            Not you?
          </button>
        </p>
        <p>The device must show this same code. If it does not, or you did not just start this, refuse it.</p>
        <p className="connect-code">{code.toUpperCase()}</p>
        <label>
          Name
          <input name="name" defaultValue={device} maxLength={100} autoComplete="off" required />
        </label>
        <p className="muted">It can add time and notes as you, and read your last two days. It cannot change or delete anything. Remove it at any time under Devices.</p>
        <Problem text={problem} />
        <div className="buttons">
          <button className="primary" disabled={busy}>
            Connect
          </button>
          <button type="button" disabled={busy} onClick={() => answer(false)}>
            Refuse
          </button>
        </div>
      </form>
    </Screen>
  );
}
