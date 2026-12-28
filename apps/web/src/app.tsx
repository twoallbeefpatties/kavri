import { useCallback, useEffect, useState } from "react";
import { Api, type Me } from "./api.js";
import { Connect } from "./connect.js";
import { Join, SetUp, SignIn } from "./sign-in.js";
import { Screen } from "./screen.js";
import { TimesheetPage } from "./timesheet.js";
import { TwoFactorCard } from "./two-factor.js";
import { useAction, Problem } from "./ui.js";
import { useLook } from "./use-look.js";

const api = new Api();
/** A device that asks to be connected opens the page with this. VS Code writes the "=" as "%3D". */
const deviceCode = () => /^#connect(?:=|%3D)([a-z]{4}-?[a-z]{4})$/i.exec(location.hash)?.[1];
const linkToken = () => /^#join=(.+)$/.exec(location.hash)?.[1];

export function App() {
  const [auth, setAuth] = useState<{ needsSetup: boolean; canSetUp: boolean; me?: Me }>();
  const [link, setLink] = useState(linkToken);
  const [device, setDevice] = useState(deviceCode);
  const [notice, setNotice] = useState("");
  const [look, changeLook] = useLook();
  const { busy, problem, run } = useAction();

  const load = useCallback(() => run(async () => setAuth(await api.auth())), [run]);
  useEffect(() => {
    // The page kept a device token here before people had accounts.
    localStorage.removeItem("tymora.token");
    void load();
    const follow = () => {
      setLink(linkToken());
      setDevice(deviceCode());
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [load]);

  // The first look failed. Keep looking, so the page opens by itself once the server or the network is back.
  const waiting = !auth && problem !== "";
  useEffect(() => {
    if (!waiting) return;
    const look = () => void api.auth().then(setAuth, () => {});
    const timer = setInterval(look, 5_000);
    window.addEventListener("online", look);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", look);
    };
  }, [waiting]);

  // Someone may have signed in from another tab since. Then there is nothing to ask for here.
  const signedOut = auth !== undefined && !auth.me && !auth.needsSetup;
  useEffect(() => {
    if (!signedOut) return;
    const look = () => void api.auth().then((found) => found.me && setAuth(found), () => {});
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [signedOut]);

  const enter = (me: Me) => {
    if (link) history.replaceState(null, "", location.pathname);
    setLink(undefined);
    setNotice("");
    setAuth({ needsSetup: false, canSetUp: false, me });
  };
  const leave = useCallback((message = "") => {
    setNotice(message);
    setAuth({ needsSetup: false, canSetUp: false });
  }, []);

  const fail = useCallback(() => leave(), [leave]);

  if (link) return <Join key={link} api={api} token={link} onDone={enter} />;
  if (!auth) {
    // Blank for the moment it takes to find out who is signed in.
    if (!problem) return null;
    return (
      <Screen title="Kavri is not answering">
        <Problem text={problem} />
        <button className="primary" disabled={busy} onClick={() => void load()}>
          Try again
        </button>
      </Screen>
    );
  }
  if (auth.me?.needsTwoFactor) {
    return <NeedsTwoFactor me={auth.me} onDone={enter} onSignOut={() => void api.signOut().then(() => leave(), () => leave())} onFail={() => leave()} />;
  }
  if (auth.me && device) {
    const close = () => {
      history.replaceState(null, "", location.pathname);
      setDevice(undefined);
    };
    const signOut = () => void api.signOut().then(() => leave(), () => leave());
    return <Connect key={device} api={api} me={auth.me} code={device} onFail={fail} onClose={close} onSwitch={signOut} />;
  }
  if (auth.me) {
    return (
      <TimesheetPage key={auth.me.id} api={api} me={auth.me} onMe={enter} look={look} onLook={changeLook} onSignOut={leave} />
    );
  }
  if (auth.needsSetup) return <SetUp api={api} allowed={auth.canSetUp} onDone={enter} />;
  return <SignIn api={api} notice={notice || (device ? "Sign in to connect your device." : "")} onDone={enter} />;
}

/** The server requires two-factor. The page opens only after the recovery codes were shown, since that happens once. */
function NeedsTwoFactor({ me, onDone, onSignOut, onFail }: { me: Me; onDone: (me: Me) => void; onSignOut: () => void; onFail: () => void }) {
  const [ready, setReady] = useState<Me>();
  return (
    <Screen title="One more step">
      <p className="muted">This server asks everyone for a code from their phone when they sign in, as well as a password.</p>
      <TwoFactorCard api={api} me={ready ?? me} onMe={setReady} onFail={onFail} />
      <div className="group">
        {ready && (
          <button className="primary" onClick={() => onDone({ ...ready, needsTwoFactor: false })}>
            Open Kavri
          </button>
        )}
        <button className="link" onClick={onSignOut}>
          Sign out
        </button>
      </div>
    </Screen>
  );
}
