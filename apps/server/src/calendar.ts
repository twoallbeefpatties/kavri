import { lookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Worker } from "node:worker_threads";
import ICAL from "ical.js";

/** A meeting in someone's calendar. It is only ever offered as a way to fill a gap, and never becomes time by itself. */
export interface Meeting {
  start: number;
  end: number;
  title: string;
}

/** Something the person can act on. It never says more about an address than that, or it could be used to look around the server's network. */
export class CalendarError extends Error {
  constructor() {
    super("Kavri could not read a calendar there. Use the secret address in iCal format from your calendar's settings, which starts with https://.");
  }
}

const MAX_BYTES = 10 * 1_048_576;
const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
/** How long a calendar is used before it is read again. */
const FRESH_MS = 10 * 60_000;
/** Repeats are counted from the first one. The library can also search for the next one without end, so this alone is not enough. */
const MAX_STEPS = 300_000;
/** How long working out a calendar may take, and the memory for it. It runs apart, so the server answers others meanwhile. */
const WORK_MS = 5_000;
const WORK_MB = 256;
/** Tests run the source, and a worker needs the built file. */
const WORKER = new URL(import.meta.url.endsWith(".ts") ? "../dist/calendar-worker.js" : "./calendar-worker.js", import.meta.url);
const DAY = 86_400_000;

/** Everything that is not a public address, so a calendar's address cannot be used to reach the server's own network. */
const PRIVATE = { ipv4: new BlockList(), ipv6: new BlockList() };
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) PRIVATE.ipv4.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 96], ["::ffff:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 32], ["2001:db8::", 32], ["2002::", 16],
  ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) PRIVATE.ipv6.addSubnet(net, bits, "ipv6");

export function isPublic(address: string): boolean {
  // One list for both would match every IPv4 address by its form in IPv6.
  const family = isIP(address) === 6 ? "ipv6" : "ipv4";
  return isIP(address) !== 0 && !PRIVATE[family].check(address, family);
}

/** Checks the address that the connection really uses, so a name cannot pass a check and then point somewhere else. */
const publicOnly: LookupFunction = (hostname, options, done) => {
  lookup(hostname, { ...options, all: true }, (error, found) => {
    const addresses = Array.isArray(found) ? found : [];
    if (error || addresses.length === 0 || !addresses.every(({ address }) => isPublic(address))) {
      done(error ?? Object.assign(new Error("Not a public address"), { code: "ENOTPUBLIC" }), "", 4);
    } else if (options.all) done(null, addresses);
    else done(null, addresses[0]!.address, addresses[0]!.family);
  });
};

/** The address to read a calendar from, or undefined if it cannot be one. Calendars often give it as webcal://. */
export function calendarUrl(text: string): string | undefined {
  try {
    const url = new URL(text.trim().replace(/^webcal:\/\//i, "https://"));
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (url.protocol !== "https:" || url.username || url.password || (isIP(host) !== 0 && !isPublic(host))) return undefined;
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

/** Reads a calendar over HTTPS, from public addresses only. */
export async function download(address: string): Promise<string> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let next: string | undefined = address;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    // Every step of a redirect is checked like the first.
    const url = next && calendarUrl(next);
    if (!url) break;
    const answer = await get(url, signal);
    if (typeof answer === "string") return answer;
    next = answer.to;
  }
  throw new CalendarError();
}

function get(url: string, signal: AbortSignal): Promise<string | { to: string | undefined }> {
  return new Promise((resolve, reject) => {
    const asked = request(url, { lookup: publicOnly, signal, agent: false, headers: { accept: "text/calendar", "user-agent": "Kavri" } }, (response) => {
      const { statusCode = 0, headers } = response;
      if (statusCode >= 300 && statusCode < 400) {
        response.destroy();
        return resolve({ to: headers.location && URL.canParse(headers.location, url) ? new URL(headers.location, url).href : undefined });
      }
      if (statusCode !== 200) {
        response.destroy();
        return reject(new CalendarError());
      }
      const parts: Buffer[] = [];
      let size = 0;
      response.on("data", (part: Buffer) => {
        size += part.length;
        if (size > MAX_BYTES) response.destroy(new CalendarError());
        else parts.push(part);
      });
      response.on("error", reject);
      response.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    });
    asked.on("error", reject);
    asked.end();
  });
}

/** Turns a calendar's text into something that can be asked for meetings. */
export function parseCalendar(text: string): ICAL.Component {
  try {
    const found = ICAL.parse(text) as [string, ...unknown[]];
    // Several calendars in one file come back as a list of them.
    const calendar = new ICAL.Component(Array.isArray(found[0]) ? (found[0] as unknown as [string, unknown[], unknown[]]) : (found as never));
    if (calendar.name !== "vcalendar") throw new CalendarError();
    return calendar;
  } catch {
    throw new CalendarError();
  }
}

/**
 * Meetings that share any time with the range. All-day ones, cancelled ones, and ones that leave the person free are
 * left out. `timeZone` is for calendars that give times without saying where.
 */
export function meetingsBetween(calendar: ICAL.Component, from: number, to: number, timeZone: string): Meeting[] {
  const meetings = new Map<string, Meeting>();
  const fallback = zoneOf(String(calendar.getFirstPropertyValue("x-wr-timezone") ?? "")) ?? timeZone;
  const instant = (time: ICAL.Time, parameter: unknown) => {
    // The library knows zones that the file describes, and UTC. Others come by name only.
    if (time.zone && time.zone !== ICAL.Timezone.localTimezone && time.zone.tzid !== "floating") return time.toUnixTime() * 1000;
    return zonedTime(time, zoneOf(String(parameter ?? "")) ?? fallback);
  };

  const events = calendar.getAllSubcomponents("vevent");
  /** Moments of a repeating meeting that have an event of their own, by its ID. */
  const changed = new Map<string, Set<number>>();
  for (const event of events) {
    const moved = event.getFirstProperty("recurrence-id");
    if (!moved) continue;
    const id = String(event.getFirstPropertyValue("uid"));
    changed.set(id, (changed.get(id) ?? new Set()).add(instant(moved.getFirstValue() as ICAL.Time, moved.getParameter("tzid"))));
  }

  let steps = 0;
  for (const event of events) {
    const startsAt = event.getFirstProperty("dtstart");
    const first = startsAt?.getFirstValue() as ICAL.Time | undefined;
    const status = String(event.getFirstPropertyValue("status") ?? "").toUpperCase();
    const free = String(event.getFirstPropertyValue("transp") ?? "").toUpperCase() === "TRANSPARENT";
    if (!startsAt || !first || first.isDate || status === "CANCELLED" || free) continue;

    const start = instant(first, startsAt.getParameter("tzid"));
    const endsAt = event.getFirstProperty("dtend");
    const last = endsAt?.getFirstValue() as ICAL.Time | undefined;
    const duration = event.getFirstPropertyValue("duration") as ICAL.Duration | null;
    const length = last ? instant(last, endsAt!.getParameter("tzid")) - start : duration ? duration.toSeconds() * 1000 : 0;
    // Something of a day or more is a trip or a holiday, not a meeting.
    if (!(length > 0) || length >= DAY) continue;
    const title = String(event.getFirstPropertyValue("summary") ?? "").slice(0, 200);
    const add = (at: number) => {
      if (at < to && at + length > from) meetings.set(`${at}:${length}:${title}`, { start: at, end: at + length, title });
    };

    const own = event.getFirstProperty("recurrence-id") !== null;
    if (own || (!event.hasProperty("rrule") && !event.hasProperty("rdate"))) {
      add(start);
      continue;
    }
    if (start >= to) continue;
    const rules = event.getAllProperties("rrule").map((rule) => rule.getFirstValue() as ICAL.Recur);
    if (!event.hasProperty("rdate") && rules.every(({ until }) => until && until.toUnixTime() * 1000 < from - 2 * DAY)) continue;
    const skip = changed.get(String(event.getFirstPropertyValue("uid")));
    const repeats = new ICAL.RecurExpansion({ component: event, dtstart: first });
    for (let time = repeats.next(); time; time = repeats.next()) {
      if (++steps > MAX_STEPS) throw new CalendarError();
      const at = instant(time, startsAt.getParameter("tzid"));
      if (at >= to) break;
      if (!skip?.has(at)) add(at);
    }
  }
  return [...meetings.values()].sort((a, b) => a.start - b.start || a.end - b.end);
}

function zoneOf(name: string): string | undefined {
  try {
    return name ? new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions().timeZone : undefined;
  } catch {
    return undefined;
  }
}

const formats = new Map<string, Intl.DateTimeFormat>();
function formatFor(timeZone: string): Intl.DateTimeFormat {
  const known = formats.get(timeZone);
  if (known) return known;
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  });
  formats.set(timeZone, format);
  return format;
}

/** The moment a clock in this zone shows this time. */
function zonedTime({ year, month, day, hour, minute, second }: ICAL.Time, timeZone: string): number {
  const wanted = Date.UTC(year, month - 1, day, hour, minute, second);
  const format = formatFor(timeZone);
  const shownAt = (at: number) => {
    const parts = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
  };
  const guess = wanted - (shownAt(wanted) - wanted);
  // The clock may change between the guess and the answer.
  return guess - (shownAt(guess) - wanted);
}

interface Asked {
  from: number;
  to: number;
  timeZone: string;
}

/** Works out the meetings in a thread of its own, and stops it when it takes too long or too much memory. */
function workOut(text: string, asked: Asked, limitMs: number): Promise<Meeting[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER, { workerData: { text, ...asked }, resourceLimits: { maxOldGenerationSizeMb: WORK_MB } });
    const stop = setTimeout(() => finish(undefined), limitMs);
    const finish = (found: Meeting[] | undefined) => {
      clearTimeout(stop);
      void worker.terminate();
      if (found) resolve(found);
      else reject(new CalendarError());
    };
    worker.once("message", finish);
    worker.once("error", () => finish(undefined));
    worker.once("exit", () => finish(undefined));
  });
}

interface Kept {
  url: string;
  at: number;
  text: Promise<string>;
  /** One at a time for each person, so many questions at once cannot start many threads. */
  last: Promise<unknown>;
  /** It could not be worked out, so it is not tried again until it is read again. */
  failed: boolean;
}

/** Calendars that were read lately. They are kept in memory only. */
export class Calendars {
  readonly #read: (url: string) => Promise<string>;
  readonly #limitMs: number;
  readonly #kept = new Map<string, Kept>();

  constructor(read: (url: string) => Promise<string> = download, limitMs = WORK_MS) {
    this.#read = read;
    this.#limitMs = limitMs;
  }

  /** Fails with a CalendarError, whatever went wrong. */
  async meetings(person: string, url: string, range: Asked, now: number): Promise<Meeting[]> {
    let kept = this.#kept.get(person);
    if (!kept || kept.url !== url || now - kept.at >= FRESH_MS) {
      kept = { url, at: now, text: this.#read(url), last: Promise.resolve(), failed: false };
      this.#kept.set(person, kept);
    }
    const calendar = kept;
    const work = calendar.last.then(async () => {
      if (calendar.failed) throw new CalendarError();
      try {
        return await workOut(await calendar.text, range, this.#limitMs);
      } catch {
        calendar.failed = true;
        throw new CalendarError();
      }
    });
    calendar.last = work.catch(() => {});
    return work;
  }

  forget(person: string) {
    this.#kept.delete(person);
  }
}
