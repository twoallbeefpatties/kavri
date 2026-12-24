import { useState } from "react";
import { longDate } from "./format.js";
import { quietDevices } from "./quiet.js";
import { To, useLoad, useShared } from "./shared.js";

const KEY = "kavri.quietDevices";

/** Says when a device that used to record has stopped. Only ever about the person's own devices. */
export function QuietNotice() {
  const { now } = useShared();
  const devices = useLoad("devices", (api) => api.devices())?.devices ?? [];
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(KEY));
  const quiet = quietDevices(devices, now);
  // Another device, or the same one another time, brings it back after it was dismissed.
  const sign = quiet.map(({ device, since }) => `${device.id}-${since}`).join();
  if (quiet.length === 0 || sign === dismissed) return null;
  return (
    <div className="notice">
      {quiet.map(({ device, kind, since }, index) => (
        <div key={device.id} className="notice-line">
          <span>
            <strong>{device.name}</strong>{" "}
            {kind === "gone"
              ? `has not connected since ${longDate.format(since)}. Its time may be waiting on that computer.`
              : `connects, but has recorded nothing since ${longDate.format(since)}. Check that recording is not paused there.`}
          </span>
          {index === 0 && (
            <span className="group">
              <To to="devices">Devices</To>
              <button
                className="link"
                onClick={() => {
                  localStorage.setItem(KEY, sign);
                  setDismissed(sign);
                }}
              >
                Dismiss
              </button>
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
