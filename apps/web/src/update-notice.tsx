import { useState } from "react";
import { useLoad, useShared } from "./shared.js";

const KEY = "kavri.update";

/** Tells an owner about a newer release, once for each. Only they can look for one, and only if they turned that on. */
export function UpdateNotice() {
  return useShared().me.permissions.includes("server.manage") ? <Newer /> : null;
}

function Newer() {
  const status = useLoad("updates", (api) => api.updates());
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(KEY));
  const newer = status?.newer;
  if (!newer || newer.release === dismissed) return null;
  return (
    <div className="notice notice-line">
      <span>
        <strong>Kavri {newer.release} is out.</strong> This server has {status.release}. Update it before your extensions.
      </span>
      <span className="group">
        <a href={newer.url} target="_blank" rel="noreferrer">
          What is new
        </a>
        <button
          className="link"
          onClick={() => {
            localStorage.setItem(KEY, newer.release);
            setDismissed(newer.release);
          }}
        >
          Dismiss
        </button>
      </span>
    </div>
  );
}
