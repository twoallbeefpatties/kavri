import type { Device } from "./api.js";
import { shiftDay } from "./day.js";

/** A day off or a day of meetings is not a problem yet. */
const MISSED_DAYS = 2;

export interface QuietDevice {
  device: Device;
  /** It cannot be reached at all, or it connects and records nothing. */
  kind: "gone" | "silent";
  since: number;
}

/** Working days between two moments, without the days they are on. */
export function missedWeekdays(from: number, now: number): number {
  let missed = 0;
  for (let day = shiftDay(new Date(from), 1); shiftDay(day, 1).getTime() <= now; day = shiftDay(day, 1)) {
    if (day.getDay() !== 0 && day.getDay() !== 6) missed++;
  }
  return missed;
}

/** Devices that recorded on most days and then stopped, so lost time is noticed in days and not at the end of the month. */
export function quietDevices(devices: readonly Device[], now: number): QuietDevice[] {
  return devices.flatMap((device): QuietDevice[] => {
    const { lastSeenAt, lastRecordedAt, regular } = device;
    if (!regular || device.agent || lastSeenAt === null || !lastRecordedAt) return [];
    if (missedWeekdays(lastSeenAt, now) >= MISSED_DAYS) return [{ device, kind: "gone", since: lastSeenAt }];
    if (missedWeekdays(lastRecordedAt, now) >= MISSED_DAYS) return [{ device, kind: "silent", since: lastRecordedAt }];
    return [];
  });
}
