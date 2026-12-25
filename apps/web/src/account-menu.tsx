import { useCallback, useRef, useState } from "react";
import type { Me } from "./api.js";
import { initialsOf } from "./format.js";
import { useDismiss } from "./ui.js";
import type { Place } from "./use-look.js";
import { roleName } from "./work.js";

const LINKS = { profile: "My profile", reports: "My time report", devices: "Devices" } as const;

/** Who is signed in, at the bottom of the sidebar, and what they can do with their account. */
export function AccountMenu({ me, place, onSignOut, onSimple }: { me: Me; place: Place; onSignOut: () => void; onSimple?: (() => void) | undefined }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, box, close);
  const role = roleName(me.role);
  const face = (
    <span className="avatar" aria-hidden="true">
      {initialsOf(me.name)}
    </span>
  );
  return (
    <div className="account" ref={box}>
      <button
        className="who"
        aria-expanded={open}
        aria-label={`Account: ${me.name}`}
        title={me.name}
        onClick={() => setOpen(!open)}
      >
        {face}
        <span className="who-text">
          <strong>{me.name}</strong>
          <span className="sub">{role}</span>
        </span>
      </button>
      {open && (
        <div className="account-menu">
          <div className="account-head">
            {face}
            <span className="who-text">
              <strong>{me.name}</strong>
              <span className="sub">{me.email}</span>
            </span>
          </div>
          {(Object.keys(LINKS) as (keyof typeof LINKS)[]).map((id) => (
            <a key={id} href={`#${id}`} aria-current={place === id ? "page" : undefined} onClick={close}>
              {LINKS[id]}
            </a>
          ))}
          {onSimple && (
            <a
              href="#timesheet"
              onClick={() => {
                close();
                onSimple();
              }}
            >
              Simple timer
            </a>
          )}
          <div className="leave">
            <button
              className="sign-out"
              onClick={() => {
                close();
                onSignOut();
              }}
            >
              Sign out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
