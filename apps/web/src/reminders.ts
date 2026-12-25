import type { Timer } from "@kavri/core";
import type { Device } from "./api.js";
import { quietDevices } from "./quiet.js";

/** What is worth a notification. Uses no browser API. */
export interface Reminder {
  /** The same for as long as it is about the same thing, so it is shown once. */
  id: string;
  title: string;
  /** Never what the time is for, since this can show on a locked screen. */
  body: string;
  /** The page that helps. */
  to: string;
}

/** How long a timer may run first. It has nothing to do with when time is marked as long. */
export const HOURS = [2, 3, 5, 8];
export const DEFAULT_HOURS = 5;
/** Reads the saved choice. Anything else falls back to the default. */
export const hoursFrom = (saved: string | null) => HOURS.find((hours) => String(hours) === saved) ?? DEFAULT_HOURS;

export function remindersOf(running: Timer | undefined, devices: readonly Device[], now: number, hours = DEFAULT_HOURS): Reminder[] {
  const reminders: Reminder[] = [];
  if (running && now - running.start >= hours * 3_600_000) {
    reminders.push({ id: `timer-${running.id}`, title: "Your timer is still running", body: `It started over ${Math.floor((now - running.start) / 3_600_000)} hours ago.`, to: "timesheet" });
  }
  for (const { device, kind, since } of quietDevices(devices, now)) {
    reminders.push({
      id: `${kind}-${device.id}-${since}`,
      title: "A device has stopped recording",
      body: kind === "gone" ? "It has not connected for days." : "It connects, but has recorded nothing for days.",
      to: "devices",
    });
  }
  return reminders;
}
