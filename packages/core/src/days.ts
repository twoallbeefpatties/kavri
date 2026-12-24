import type { Session, Timestamp } from "./types.js";

export interface DaySlice {
  /** Local calendar date, YYYY-MM-DD. */
  date: string;
  start: Timestamp;
  end: Timestamp;
}

const HOUR = 3_600_000;

/**
 * Splits a time range at local midnight, for daily reports.
 * The session itself stays whole. Works on 23- and 25-hour days.
 */
export function splitByDay(
  range: Pick<Session, "start" | "end">,
  timeZone: string,
): DaySlice[] {
  const localDate = dateFormatter(timeZone);
  const slices: DaySlice[] = [];
  let start = range.start;

  while (start < range.end) {
    const date = localDate(start);
    const end = Math.min(range.end, nextDay(start, date, localDate));
    slices.push({ date, start, end });
    start = end;
  }
  return slices;
}

/** Finds the first instant whose local date differs, by halving the search window. */
function nextDay(from: Timestamp, date: string, localDate: (at: Timestamp) => string): Timestamp {
  let same = from;
  let different = from + HOUR;
  while (localDate(different) === date) {
    same = different;
    different += HOUR;
  }
  while (different - same > 1) {
    const middle = Math.floor((same + different) / 2);
    if (localDate(middle) === date) same = middle;
    else different = middle;
  }
  return different;
}

function dateFormatter(timeZone: string): (at: Timestamp) => string {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    calendar: "gregory",
    numberingSystem: "latn",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return (at) => {
    const parts = Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
}
