import type { Range } from "@kavri/core";

export const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
export const dateAndClock = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
export const longDate = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });
export const monthDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
export const weekdayDate = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
export const monthName = new Intl.DateTimeFormat(undefined, { month: "short" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
/** One letter, for under a bar. */
export const narrowDay = new Intl.DateTimeFormat(undefined, { weekday: "narrow" });
/** Intl puts these two the other way round in American English. */
export const shortDay = (at: number) => `${weekday.format(at)} ${new Date(at).getDate()}`;
export const hourLabel = new Intl.DateTimeFormat(undefined, { hour: "numeric" });
/** Short, so a range fits between two arrows. */
export const fullDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

export const moneyText = (cents: number, currency: string) =>
  new Intl.NumberFormat(undefined, { style: "currency", currency }).format(cents / 100);

const two = (value: number) => String(value).padStart(2, "0");
/** A day as the server and date fields write it, such as 2026-12-21. */
export const dateText = (at: number) => {
  const date = new Date(at);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
};

/** Up to two letters to stand in for a picture. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/);
  const first = (word: string | undefined) => [...(word ?? "")][0] ?? "";
  return (first(words[0]) + (words.length > 1 ? first(words.at(-1)) : "")).toUpperCase();
}

/** How long ago, in the largest unit that fits. */
export function agoText(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 2) return "just now";
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  return fullDate.format(at);
}

/** Times only. Intl's own range format adds full dates to sessions that cross midnight. */
export const timesOf = ({ start, end }: Range) => `${clock.format(start)} – ${clock.format(end)}`;

export const weekText = (days: readonly Range[]) => fullDate.formatRange(days[0]!.start, days.at(-1)!.start);
