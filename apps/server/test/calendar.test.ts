import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Calendars, calendarUrl, isPublic, meetingsBetween, parseCalendar } from "../src/calendar.js";
import { Store } from "../src/store.js";

const DAY = 86_400_000;
const file = (...events: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//test//EN", ...events, "END:VCALENDAR", ""].join("\r\n");
const event = (...lines: string[]) => ["BEGIN:VEVENT", "UID:one", "DTSTAMP:20260101T000000Z", ...lines, "END:VEVENT"].join("\r\n");
/** Meetings from Jan 5 (a Monday) on, as local text. */
const found = (text: string, days = 7, zone = "UTC") =>
  meetingsBetween(parseCalendar(text), Date.UTC(2026, 0, 5), Date.UTC(2026, 0, 5 + days), zone).map(({ start, end, title }) => [
    new Date(start).toISOString().slice(5, 16), (end - start) / 60_000, title,
  ]);

describe("reading a calendar", () => {
  it("reads one meeting, whichever way its time is given", () => {
    const summary = "SUMMARY:Sync";
    expect(found(file(event("DTSTART:20260106T150000Z", "DTEND:20260106T153000Z", summary)))).toEqual([["01-06T15:00", 30, "Sync"]]);
    expect(found(file(event("DTSTART:20260106T150000Z", "DURATION:PT45M", summary)))).toEqual([["01-06T15:00", 45, "Sync"]]);
    const local = ["DTEND;TZID=America/Chicago:20260106T100000", summary];
    expect(found(file(event("DTSTART;TZID=America/Chicago:20260106T090000", ...local)))).toEqual([["01-06T15:00", 60, "Sync"]]);
    expect(found(file(event("DTSTART:20260106T090000", "DTEND:20260106T100000", summary)), 7, "America/Chicago")).toEqual([["01-06T15:00", 60, "Sync"]]);
    const named = file("X-WR-TIMEZONE:Asia/Tokyo", event("DTSTART:20260106T090000", "DTEND:20260106T100000", summary));
    expect(found(named)).toEqual([["01-06T00:00", 60, "Sync"]]);
  });

  it("knows a time zone that only the file describes, as Outlook sends", () => {
    const zone = [
      "BEGIN:VTIMEZONE", "TZID:Odd Office Time", "BEGIN:STANDARD", "DTSTART:16010101T000000", "TZOFFSETFROM:-0600", "TZOFFSETTO:-0600", "END:STANDARD", "END:VTIMEZONE",
    ].join("\r\n");
    expect(found(file(zone, event("DTSTART;TZID=Odd Office Time:20260106T090000", "DTEND;TZID=Odd Office Time:20260106T093000", "SUMMARY:Sync")))).toEqual([["01-06T15:00", 30, "Sync"]]);
  });

  it("follows repeats, with days left out, moved, and cancelled", () => {
    const text = file(
      event("DTSTART:20250901T090000Z", "DTEND:20250901T091500Z", "RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR", "EXDATE:20260106T090000Z", "SUMMARY:Standup"),
      event("RECURRENCE-ID:20260107T090000Z", "DTSTART:20260107T130000Z", "DTEND:20260107T133000Z", "SUMMARY:Standup, later"),
      event("RECURRENCE-ID:20260108T090000Z", "DTSTART:20260108T090000Z", "DTEND:20260108T091500Z", "STATUS:CANCELLED", "SUMMARY:Standup"),
    );
    expect(found(text)).toEqual([["01-05T09:00", 15, "Standup"], ["01-07T13:00", 30, "Standup, later"], ["01-09T09:00", 15, "Standup"]]);
  });

  it("keeps the clock time of a repeat when clocks change", () => {
    const text = file(event("DTSTART;TZID=America/Chicago:20250701T090000", "DTEND;TZID=America/Chicago:20250701T093000", "RRULE:FREQ=WEEKLY;BYDAY=TU", "SUMMARY:Weekly"));
    // 9:00 is 14:00 in UTC in summer and 15:00 in winter.
    expect(found(text)).toEqual([["01-06T15:00", 30, "Weekly"]]);
  });

  it("counts repeats from the first, and stops when they end", () => {
    const repeat = (rule: string) => found(file(event("DTSTART:20260104T090000Z", "DTEND:20260104T093000Z", `RRULE:${rule}`, "SUMMARY:x"))).length;
    expect(repeat("FREQ=DAILY;COUNT=3")).toBe(2);
    expect(repeat("FREQ=DAILY;UNTIL=20260106T090000Z")).toBe(2);
    expect(repeat("FREQ=DAILY;INTERVAL=2")).toBe(3);
  });

  it("leaves out whole days, cancelled ones, and ones that leave the person free", () => {
    expect(
      found(
        file(
          event("DTSTART;VALUE=DATE:20260106", "DTEND;VALUE=DATE:20260107", "SUMMARY:Holiday"),
          event("DTSTART:20260106T000000Z", "DTEND:20260108T000000Z", "SUMMARY:Trip"),
          event("DTSTART:20260106T150000Z", "DTEND:20260106T153000Z", "STATUS:CANCELLED", "SUMMARY:Off"),
          event("DTSTART:20260106T150000Z", "DTEND:20260106T153000Z", "TRANSP:TRANSPARENT", "SUMMARY:Focus"),
          event("DTSTART:20260106T150000Z", "SUMMARY:Reminder"),
        ),
      ),
    ).toEqual([]);
  });

  it("refuses what is not a calendar, and gives up on one made to keep it busy", () => {
    for (const text of ["", "<html></html>", "BEGIN:VCARD\r\nEND:VCARD"]) expect(() => parseCalendar(text)).toThrow("could not read");
    const endless = file(event("DTSTART:20200101T000000Z", "DTEND:20200101T000001Z", "RRULE:FREQ=SECONDLY", "SUMMARY:x"));
    expect(() => found(endless)).toThrow("could not read");
  });
});

describe("addresses", () => {
  it("must be public and use HTTPS", () => {
    expect(calendarUrl(" webcal://example.com/a.ics#x ")).toBe("https://example.com/a.ics");
    for (const bad of [
      "http://example.com/a.ics", "file:///etc/passwd", "nope", "https://user:pass@example.com/", "https://127.0.0.1/", "https://2130706433/", "https://0x7f.1/",
      "https://[::1]/", "https://[::ffff:10.0.0.1]/", "https://10.1.2.3/", "https://169.254.169.254/latest",
    ]) expect([bad, calendarUrl(bad)]).toEqual([bad, undefined]);
  });

  it("knows which ones belong to a private network", () => {
    for (const address of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) expect([address, isPublic(address)]).toEqual([address, true]);
    for (const address of ["10.0.0.1", "172.16.0.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:192.168.1.1", "64:ff9b::a00:1", "localhost"]) {
      expect([address, isPublic(address)]).toEqual([address, false]);
    }
  });
});

describe("offering meetings", () => {
  const NOW = Date.UTC(2026, 0, 6, 18);
  const URL_OF = { sam: "https://calendar.example.com/private-abc/basic.ics", other: "https://calendar.example.com/broken.ics" };
  let store: Store;
  let app: FastifyInstance;
  let now: number;
  let asked: string[];
  let sam: Record<string, string>;
  let zach: Record<string, string>;
  let samId: string;
  beforeEach(async () => {
    [now, asked] = [NOW, []];
    store = new Store(":memory:");
    const text = file(event("DTSTART:20260106T150000Z", "DTEND:20260106T153000Z", "SUMMARY:Pay review"));
    app = await buildApp({
      store,
      now: () => now,
      readCalendar: async (url) => {
        asked.push(url);
        if (url !== URL_OF.sam) throw new Error(`no answer from ${url}`);
        return text;
      },
    });
    const add = (name: string, role: "owner" | "user") => store.createUser({ name, email: `${name}@example.com`, role, passwordHash: "x" }, NOW)!.id;
    const web = (id: string) => ({ cookie: `kavri_session=${store.signIn(id, NOW)}` });
    zach = web(add("zach", "owner"));
    sam = web((samId = add("sam", "user")));
  });
  afterEach(async () => {
    await app.close();
    store.close();
  });
  const call = (method: "GET" | "PUT" | "DELETE", url: string, headers: Record<string, string>, payload?: object) =>
    app.inject({ method, url: `/v1${url}`, headers, ...(payload && { payload }) });
  const meetings = async (who = sam) =>
    (await call("GET", `/meetings?from=${NOW - DAY}&to=${NOW + DAY}&timeZone=UTC`, who)).json();
  const meeting = { start: Date.UTC(2026, 0, 6, 15), end: Date.UTC(2026, 0, 6, 15, 30) };

  it("is off at first, hides names until asked, and never becomes time", async () => {
    expect(await meetings()).toEqual({ meetings: [], failed: false });
    const set = await call("PUT", "/me/calendar", sam, { url: URL_OF.sam });
    expect(set.json().calendar).toEqual({ host: "calendar.example.com", titles: false });
    expect(await meetings()).toEqual({ meetings: [meeting], failed: false });
    await call("PUT", "/me/calendar", sam, { titles: true });
    expect(await meetings()).toEqual({ meetings: [{ ...meeting, title: "Pay review" }], failed: false });
    expect(await meetings(zach)).toEqual({ meetings: [], failed: false });

    const { drafts, entries } = (await call("GET", `/review?from=${NOW - DAY}&to=${NOW + DAY}`, sam)).json();
    expect([drafts, entries]).toEqual([[], []]);
    // Its address works like a password, so nothing gives it back.
    for (const url of ["/auth", "/export"]) expect((await call("GET", url, sam)).body).not.toContain("private-abc");
  });

  it("asks the calendar again only after a while, and forgets it when it is removed", async () => {
    await call("PUT", "/me/calendar", sam, { url: URL_OF.sam });
    await meetings();
    await meetings();
    expect(asked).toHaveLength(1);
    now += 11 * 60_000;
    await meetings();
    expect(asked).toHaveLength(2);
    expect((await call("DELETE", "/me/calendar", sam)).json().calendar).toBeNull();
    expect([store.calendar(samId), await meetings(), asked.length]).toEqual([undefined, { meetings: [], failed: false }, 2]);
  });

  it("says when it cannot be read, and never why", async () => {
    for (const url of [URL_OF.other, "http://calendar.example.com/a.ics", "https://192.168.1.1/a.ics"]) {
      const reply = await call("PUT", "/me/calendar", sam, { url });
      expect([reply.statusCode, reply.json().error.code]).toEqual([400, "bad_calendar"]);
      expect(reply.body).not.toContain("no answer");
    }
    expect((await call("PUT", "/me/calendar", sam, { titles: true })).statusCode).toBe(400);
    store.setCalendar(samId, { url: URL_OF.other, titles: false });
    expect(await meetings()).toEqual({ meetings: [], failed: true });
  });

  it("limits how often it can be made to ask", async () => {
    const tries = [];
    for (let i = 0; i < 12; i++) tries.push((await call("PUT", "/me/calendar", sam, { url: `https://example.com/${i}` })).statusCode);
    expect([tries.filter((code) => code === 400).length, tries.at(-1)]).toEqual([10, 429]);
  });
});

it("stops a calendar that never comes to an end, and goes on answering meanwhile", async () => {
  const endless = file(event("DTSTART:20200101T090000Z", "DTEND:20200101T093000Z", "RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=31", "SUMMARY:x"));
  const calendars = new Calendars(async () => endless, 400);
  const range = { from: Date.UTC(2026, 0, 5), to: Date.UTC(2026, 0, 6), timeZone: "UTC" };
  let ticks = 0;
  const clock = setInterval(() => ticks++, 20);
  await expect(calendars.meetings("sam", "a", range, 0)).rejects.toThrow("could not read");
  clearInterval(clock);
  expect(ticks).toBeGreaterThan(5);
  // Not worked out again until it is read again.
  const asked = Date.now();
  await expect(calendars.meetings("sam", "a", range, 1)).rejects.toThrow("could not read");
  expect(Date.now() - asked).toBeLessThan(200);
});
