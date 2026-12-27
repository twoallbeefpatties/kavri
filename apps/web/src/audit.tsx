import { useEffect, useRef, useState } from "react";
import type { AuditEvent } from "./api.js";
import { AREAS, changeText, sayEvent, timeText } from "./audit-text.js";
import { dayOf, shiftDay } from "./day.js";
import { dateText, fullDate } from "./format.js";
import { PageHead, useLoad, useRemembered, useShared } from "./shared.js";

const NO_FILTER = { from: "", to: "", person: "", area: "", text: "" };
type Filter = typeof NO_FILTER;
/** Searching waits until someone stops typing for this long. */
const TYPING_MS = 300;

/** Whole local days, as the date fields say them. */
function queryOf({ from, to, person, area, text }: Filter): URLSearchParams {
  const query = new URLSearchParams();
  if (from) query.set("from", String(Math.max(0, dayOf(from).getTime())));
  if (to) query.set("to", String(Math.max(0, shiftDay(dayOf(to), 1).getTime())));
  if (person) query.set("person", person);
  if (area) query.set("area", area);
  if (text.trim()) query.set("text", text.trim());
  return query;
}

/** Who changed what on this server. `item` is a person to start with. */
export function AuditPage({ item }: { item: string }) {
  const { catalog, now } = useShared();
  const [filter, setFilter] = useRemembered<Filter>("audit", { ...NO_FILTER, person: item });
  const [typed, setTyped] = useState(filter.text);
  // The last one seen on each page before this one, so there is a way back.
  const [pages, setPages] = useRemembered<number[]>("audit pages", []);
  const set = (changes: Partial<Filter>) => {
    setFilter({ ...filter, ...changes });
    setPages([]);
  };
  useEffect(() => {
    if (typed === filter.text) return;
    const wait = setTimeout(() => set({ text: typed }), TYPING_MS);
    return () => clearTimeout(wait);
  }, [typed, filter]);

  const wrong = filter.from !== "" && filter.to !== "" && filter.to < filter.from;
  const query = queryOf(filter);
  const page = new URLSearchParams(query);
  if (pages.length > 0) page.set("before", String(pages.at(-1)));
  const loaded = useLoad(`audit:${page}`, (api) => api.audit(page.toString()));
  // The last answer stays until the next is there, so the page does not jump while someone types.
  const last = useRef(loaded);
  if (loaded) last.current = loaded;
  const shown = last.current;
  const filtered = Object.values(filter).some(Boolean);
  const file = (format: string) => {
    const all = new URLSearchParams(query);
    all.set("format", format);
    return `/v1/audit/export?${all}`;
  };
  const days = new Map<string, AuditEvent[]>();
  for (const event of shown?.events ?? []) days.set(dateText(event.at), [...(days.get(dateText(event.at)) ?? []), event]);
  // Someone who was deleted has no name here any more, but their ID still finds them.
  const known = catalog.people.some(({ id }) => id === filter.person);

  return (
    <>
      <PageHead
        title="Audit log"
        hint="Who changed what on this server, and who signed in. Nothing in it can be changed or deleted. It never holds anyone's time, or an email, link, or token."
      >
        <a className="button" href={file("csv")} download>
          Export for spreadsheet
        </a>
        <a className="button" href={file("json")} download>
          Export as JSON
        </a>
      </PageHead>
      <div className="audit-filter" role="search">
        <label>
          Find
          <input type="search" placeholder="Name, project, or word" maxLength={200} value={typed} onChange={(event) => setTyped(event.target.value)} />
        </label>
        <label>
          Person
          <select value={filter.person} onChange={(event) => set({ person: event.target.value })}>
            <option value="">Everyone</option>
            {catalog.people.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
            {filter.person && !known && <option value={filter.person}>Someone deleted</option>}
          </select>
        </label>
        <label>
          About
          <select value={filter.area} onChange={(event) => set({ area: event.target.value })}>
            <option value="">Everything</option>
            {Object.entries(AREAS).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          From
          <input type="date" max={dateText(now)} value={filter.from} onChange={(event) => set({ from: event.target.value })} />
        </label>
        <label>
          To
          <input type="date" max={dateText(now)} value={filter.to} onChange={(event) => set({ to: event.target.value })} />
        </label>
        {filtered && (
          <button
            className="link"
            onClick={() => {
              setTyped("");
              set(NO_FILTER);
            }}
          >
            Clear
          </button>
        )}
      </div>
      {filtered && <p className="muted footnote">An export has only what this filter leaves.</p>}
      {wrong && <p className="problem">The last day is before the first.</p>}
      {!shown && <p className="muted">Loading…</p>}
      {shown?.events.length === 0 && <p className="empty">{filtered ? "Nothing matches." : "Nothing has been noted yet."}</p>}
      <div className={loaded ? undefined : "stale"} aria-busy={!loaded}>
        {[...days].map(([day, events]) => (
          <section key={day}>
            <h2>{fullDate.format(dayOf(day))}</h2>
            <ul className="audit" aria-label={fullDate.format(dayOf(day))}>
              {events.map((event) => (
                <Line key={event.id} event={event} />
              ))}
            </ul>
          </section>
        ))}
      </div>
      {shown && (pages.length > 0 || shown.more) && (
        <div className="group audit-pages">
          <button disabled={pages.length === 0} onClick={() => setPages(pages.slice(0, -1))}>
            Newer
          </button>
          <button disabled={!shown.more || !loaded} onClick={() => setPages([...pages, shown.events.at(-1)!.id])}>
            Older
          </button>
        </div>
      )}
    </>
  );
}

function Line({ event }: { event: AuditEvent }) {
  const { who, what } = sayEvent(event);
  return (
    <li className={event.action === "sign_in_failed" ? "failed" : undefined}>
      <span className="muted">{timeText(event.at)}</span>
      <span>
        <strong>{who}</strong> {what}
        {event.changes.map((change) => (
          <span key={change.field} className="part">
            {changeText(change)}
          </span>
        ))}
      </span>
      <span className="muted">{AREAS[event.area] ?? event.area}</span>
    </li>
  );
}
