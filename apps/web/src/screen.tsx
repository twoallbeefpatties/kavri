import { useEffect, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { clock, longDate } from "./format.js";

/** The frame around everything shown before someone is signed in. */
export function Screen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="gate">
      <Clock />
      <main>
        <div className="gate-form">
          <h1>{title}</h1>
          {children}
        </div>
      </main>
    </div>
  );
}

const TICKS = Array.from({ length: 60 }, (_, minute) => minute);

/** Tymora's logo as a working clock. The bright arc is how much of this hour has gone. */
function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);
  const minute = now.getMinutes() + now.getSeconds() / 60;
  const hour = (now.getHours() % 12) + minute / 60;
  return (
    <div className="gate-side">
      <p className="brand">
        <img src="/icon.svg" alt="" width="28" height="28" /> Tymora
      </p>
      <svg className="gate-clock" viewBox="-110 -110 220 220" aria-hidden="true">
        <circle className="face" r="106" />
        {TICKS.map((tick) => (
          <line key={tick} className={tick % 5 === 0 ? "tick long" : "tick"} y1="-84" y2={tick % 5 === 0 ? -75 : -80} transform={`rotate(${tick * 6})`} />
        ))}
        <circle className="rest" r="95" />
        <circle className="gone" r="95" pathLength="60" strokeDasharray={`${minute} 60`} transform="rotate(-90)" />
        <line className="hand" y2="-42" transform={`rotate(${hour * 30})`} />
        <line className="hand" y2="-66" transform={`rotate(${minute * 6})`} />
        <circle className="pin" r="5" />
      </svg>
      <p className="gate-time">
        <span>{clock.format(now)}</span>
        {longDate.format(now)}
      </p>
    </div>
  );
}

/** A password field whose contents can be shown while typing. */
export function PasswordInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const [shown, setShown] = useState(false);
  return (
    <span className="password">
      <input {...props} name="password" type={shown ? "text" : "password"} maxLength={200} required />
      <button type="button" className="quiet" aria-label={shown ? "Hide password" : "Show password"} onClick={() => setShown(!shown)}>
        {shown ? "Hide" : "Show"}
      </button>
    </span>
  );
}
