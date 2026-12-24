import type { Range } from "@tymora/core";

export const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
export const dateAndClock = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
export const longDate = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
/** Intl puts these two the other way round in American English. */
export const shortDay = (at: number) => `${weekday.format(at)} ${new Date(at).getDate()}`;
export const hourLabel = new Intl.DateTimeFormat(undefined, { hour: "numeric" });
const weekDates = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", year: "numeric" });

/** Times only. Intl's own range format adds full dates to sessions that cross midnight. */
export const timesOf = ({ start, end }: Range) => `${clock.format(start)} – ${clock.format(end)}`;

export const weekText = (days: readonly Range[]) => weekDates.formatRange(days[0]!.start, days.at(-1)!.start);
