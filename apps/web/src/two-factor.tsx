import { useMemo, useState } from "react";
import { encode } from "uqr";
import type { Api, Me } from "./api.js";
import { CodeField } from "./sign-in.js";
import { CopyText, Dialog, fieldsOf, Heading, Problem, useAction } from "./ui.js";

type Open =
  | { step: "password" | "off" | "codes" }
  | { step: "scan"; secret: string; link: string }
  | { step: "save"; codes: string[] };

const TITLES = {
  password: "Turn on two-factor sign-in",
  scan: "Scan this with your app",
  save: "Save your recovery codes",
  codes: "Make new recovery codes",
  off: "Turn off two-factor sign-in",
};

export function TwoFactorCard({ api, me, onMe, onFail }: { api: Api; me: Me; onMe: (me: Me) => void; onFail: (error: unknown) => void }) {
  const [open, setOpen] = useState<Open>();
  const { busy, problem, run } = useAction(onFail);
  const showCodes = (codes: string[]) => {
    setOpen({ step: "save", codes });
    onMe({ ...me, twoFactor: true, recoveryCodesLeft: codes.length });
  };
  const password = (
    <label>
      Current password
      <input name="password" type="password" autoComplete="current-password" maxLength={200} required autoFocus />
    </label>
  );

  return (
    <section className="card">
      <Heading title="Two-factor sign-in" hint="It works with any authenticator app, such as 1Password, Google Authenticator, or Apple Passwords." />
      {me.twoFactor ? (
        <>
          <p>
            <strong>On.</strong> Signing in takes your password and a code from your phone.
            <span className="sub">
              {me.recoveryCodesLeft === 0
                ? "You have no recovery codes left. Make new ones, or you could be locked out if you lose your phone."
                : `${me.recoveryCodesLeft} recovery ${me.recoveryCodesLeft === 1 ? "code" : "codes"} left.`}
            </span>
          </p>
          <div className="buttons">
            <button onClick={() => setOpen({ step: "codes" })}>New recovery codes</button>
            <button className="danger" onClick={() => setOpen({ step: "off" })}>
              Turn off
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted">Off. Turn it on to need a code from your phone as well as your password.</p>
          <button onClick={() => setOpen({ step: "password" })}>Turn on</button>
        </>
      )}

      {open && (
        <Dialog key={open.step === "scan" ? "password" : open.step} title={TITLES[open.step]} closeName={open.step === "save" ? "Done" : "Cancel"} onClose={() => setOpen(undefined)}>
          {open.step === "password" && (
            <form
              key="password"
              onSubmit={(event) => {
                const field = fieldsOf(event);
                void run(async () => setOpen({ step: "scan", ...(await api.startTwoFactor(field("password"))) }));
              }}
            >
              {password}
              <Problem text={problem} />
              <div className="buttons">
                <button className="primary" disabled={busy}>
                  Continue
                </button>
              </div>
            </form>
          )}
          {open.step === "scan" && (
            <form
              key="scan"
              onSubmit={(event) => {
                const field = fieldsOf(event);
                void run(async () => showCodes((await api.confirmTwoFactor(field("code"))).recoveryCodes));
              }}
            >
              <QrCode text={open.link} />
              <details>
                <summary>Cannot scan it?</summary>
                <p>Enter this key in the app instead:</p>
                <CopyText label="Setup key" value={open.secret} />
              </details>
              <CodeField focus hint="The 6 digits the app shows for Kavri." />
              <Problem text={problem} />
              <p className="muted">Every other browser is signed out. Your devices stay connected.</p>
              <div className="buttons">
                <button className="primary" disabled={busy}>
                  Turn on
                </button>
              </div>
            </form>
          )}
          {open.step === "save" && (
            <div className="options">
              <p>If you lose your phone, one of these gets you in. Each works once. Keep them somewhere other than your phone, since they are not shown again.</p>
              <ul className="codes">
                {open.codes.map((code) => (
                  <li key={code}>{code}</li>
                ))}
              </ul>
              <CopyText label="All recovery codes" value={open.codes.join(" ")} />
            </div>
          )}
          {(open.step === "codes" || open.step === "off") && (
            <form
              onSubmit={(event) => {
                const field = fieldsOf(event);
                const turnOff = open.step === "off";
                void run(async () => {
                  if (!turnOff) return showCodes((await api.newRecoveryCodes(field("password"), field("code"))).recoveryCodes);
                  await api.stopTwoFactor(field("password"), field("code"));
                  setOpen(undefined);
                  onMe({ ...me, twoFactor: false, recoveryCodesLeft: 0 });
                });
              }}
            >
              <p>{open.step === "off" ? "Your password alone will be enough to sign in." : "The old ones stop working."}</p>
              {password}
              <CodeField />
              <Problem text={problem} />
              <div className="buttons">
                <button className={open.step === "off" ? "danger" : "primary"} disabled={busy}>
                  {open.step === "off" ? "Turn off" : "Make new codes"}
                </button>
              </div>
            </form>
          )}
        </Dialog>
      )}
    </section>
  );
}

/** Made in the browser, so the key is never sent to another site. */
function QrCode({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const { data, size } = encode(text, { border: 3 });
    return { size, path: data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ""))).join("") };
  }, [text]);
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code for your authenticator app" shapeRendering="crispEdges">
      <path d={path} />
    </svg>
  );
}
