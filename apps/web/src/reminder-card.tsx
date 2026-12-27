import { useEffect, useState } from "react";
import type { Api } from "./api.js";
import { HOURS, hoursFrom, remindersOf, type Reminder } from "./reminders.js";
import { Heading } from "./ui.js";

const KEY = "kavri.reminders";
const SHOWN_KEY = "kavri.reminded";
const HOURS_KEY = "kavri.reminderHours";
const EVERY_MS = 5 * 60_000;

const able = () => window.isSecureContext && "Notification" in window;
const isOn = () => able() && localStorage.getItem(KEY) === "on" && Notification.permission === "granted";

function show({ id, title, body, to }: Reminder) {
  // Another tab may show it at the same moment, and the same tag replaces it.
  const shown = new Notification(title, { body, tag: id, icon: "/icon-192.png" });
  shown.onclick = () => {
    window.focus();
    location.hash = to;
    shown.close();
  };
}

/** Looks now and then while the page is open, also in the background. The browser shows it, so no push service is told. */
export function Reminders({ api }: { api: Api }) {
  useEffect(() => {
    const look = async () => {
      if (!isOn()) return;
      // Asked again, since a page in the background does not load, and another device may have stopped the timer.
      const [{ running }, { devices }] = await Promise.all([api.timer(), api.devices()]);
      const due = remindersOf(running, devices, Date.now(), hoursFrom(localStorage.getItem(HOURS_KEY)));
      const before: string[] = JSON.parse(localStorage.getItem(SHOWN_KEY) ?? "[]");
      localStorage.setItem(SHOWN_KEY, JSON.stringify(due.map(({ id }) => id)));
      for (const reminder of due) if (!before.includes(reminder.id)) show(reminder);
    };
    // The page itself says when the server is away or the person is signed out.
    const quietly = () => void look().catch(() => {});
    quietly();
    const timer = setInterval(quietly, EVERY_MS);
    return () => clearInterval(timer);
  }, [api]);
  return null;
}

export function RemindersCard() {
  const [on, setOn] = useState(isOn);
  const [hours, setHours] = useState(() => hoursFrom(localStorage.getItem(HOURS_KEY)));
  const [problem, setProblem] = useState("");
  async function turn(wanted: boolean) {
    setProblem("");
    localStorage.removeItem(KEY);
    setOn(false);
    if (!wanted) return;
    if ((await Notification.requestPermission()) !== "granted") {
      return setProblem("Your browser blocks notifications from Kavri. Allow them in its settings for this site, then try again.");
    }
    try {
      show({ id: "on", title: "Reminders are on", body: "They will look like this.", to: "settings/reminders" });
    } catch {
      // Phones have the feature and refuse to use it from a page.
      return setProblem("This browser cannot show notifications from a page. Most phones cannot.");
    }
    localStorage.setItem(KEY, "on");
    setOn(true);
  }
  return (
    <section className="card" id="reminders">
      <Heading
        title="Reminders"
        hint="A notification when your timer has run for a while, or when a device that usually records has stopped for two working days. Each shows once, and never says what you work on. Saved in this browser only."
      />
      <p className="muted">Kavri has to be open in a tab, which can be in the background.</p>
      {able() ? (
        <div className="fields">
          <label className="check">
            <input type="checkbox" checked={on} onChange={(event) => void turn(event.target.checked)} /> Remind me in this browser
          </label>
          <label>
            When a timer has run for
            <select
              value={hours}
              onChange={(event) => {
                localStorage.setItem(HOURS_KEY, event.target.value);
                setHours(Number(event.target.value));
              }}
            >
              {HOURS.map((choice) => (
                <option key={choice} value={choice}>
                  {choice} hours
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : (
        <p>This browser only allows notifications when Kavri is opened over HTTPS.</p>
      )}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
