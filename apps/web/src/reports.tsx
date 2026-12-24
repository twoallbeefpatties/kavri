import { formatDuration, isWaiting, itemsOf, shortKey, type Range, type Review } from "@kavri/core";
import { useEffect, useRef, useState } from "react";
import { dateText, fullDate, longDate, timesOf } from "./format.js";
import {
  chunksOf,
  csvOf,
  daysOf,
  joinReviews,
  partsOf,
  periodOf,
  PERIODS,
  linkRowsOf,
  rowsOf,
  sumOf,
  summaryOf,
  type Part,
  type PeriodKind,
  type ReportRow,
} from "./report.js";
import { dayOf, shiftDay } from "./day.js";
import { LinkText } from "./links.js";
import { To, useShared } from "./shared.js";
import { liveItems } from "./week.js";

type Kind = PeriodKind | "custom";
const KINDS: Record<Kind, string> = { ...PERIODS, custom: "Custom" };
const TABS = {
  key: "Repos and labels",
  branch: "Branches",
  client: "Clients",
  project: "Projects",
  task: "Tasks",
  work: "Work types",
  detail: "Every entry",
  summary: "Written summary",
};
type Tab = keyof typeof TABS;
/** Longer ranges would take many requests. */
const MAX_DAYS = 731;

export function ReportsPage() {
  const { api, now, stamp, onFail, catalog } = useShared();
  const [kind, setKind] = useState<Kind>("week");
  const [date, setDate] = useState(() => new Date());
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [who, setWho] = useState<"person" | "agent">("person");
  const [tab, setTab] = useState<Tab>("key");
  const [loaded, setLoaded] = useState<Range & { review: Review }>();
  const latest = useRef(0);

  const custom = kind === "custom";
  const { start, end } = custom
    ? { start: dayOf(from).getTime(), end: shiftDay(dayOf(to), 1).getTime() }
    : periodOf(kind, date);
  const mistake = !custom
    ? ""
    : !(end > start)
      ? "Choose a last day on or after the first."
      : end - start > MAX_DAYS * 86_400_000
        ? "Choose two years or less."
        : "";

  useEffect(() => {
    if (mistake) return;
    const request = ++latest.current;
    void Promise.all(chunksOf({ start, end }).map((chunk) => api.review(chunk.start, chunk.end)))
      .then((reviews) => {
        if (request === latest.current) setLoaded({ start, end, review: joinReviews(reviews) });
      })
      .catch((error: unknown) => {
        if (request === latest.current) onFail(error);
      });
  }, [api, start, end, mistake, stamp, onFail]);

  const review = !mistake && loaded?.start === start && loaded.end === end ? loaded.review : undefined;
  const all = review ? partsOf([...itemsOf(review), ...liveItems(review, now)], { start, end }) : [];
  const parts = all.filter((part) => part.item.actor.type === who);
  const hasAgents = who === "agent" || all.some((part) => part.item.actor.type === "agent");
  const sum = sumOf(parts);
  const days = daysOf(parts);
  const percent = sum.total ? Math.round((sum.accepted / sum.total) * 100) : 0;
  const isNow = now >= start && now < end;

  function choose(next: Kind) {
    if (next === "custom") {
      // Start from the dates on screen.
      setFrom(dateText(start));
      setTo(dateText(Math.min(shiftDay(new Date(end), -1).getTime(), now)));
    }
    // A shorter period inside the one on screen should be the current one when it can be.
    if (now >= start && now < end) setDate(new Date(now));
    else if (!mistake) setDate(new Date(start));
    setKind(next);
  }
  function step(by: number) {
    if (!custom) setDate(new Date(periodOf(kind, date, by).start));
  }
  function save() {
    // The mark at the start tells Excel that names are UTF-8.
    const url = URL.createObjectURL(new Blob(["\ufeff", csvOf(parts, catalog)], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `kavri-${dateText(start)}-to-${dateText(shiftDay(new Date(end), -1).getTime())}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <>
      <div className="page-head">
        <h1>Reports</h1>
        <button onClick={save} disabled={parts.length === 0}>
          Export for spreadsheet
        </button>
      </div>

      <div className="bar">
        <div className="group">
          <select aria-label="Period" value={kind} onChange={(event) => choose(event.target.value as Kind)}>
            {(Object.keys(KINDS) as Kind[]).map((name) => (
              <option key={name} value={name}>
                {KINDS[name]}
              </option>
            ))}
          </select>
          {custom ? (
            <div className="group">
              <input
                type="date"
                aria-label="First day"
                value={from}
                onChange={(event) => setFrom(event.target.value)}
              />
              to
              <input type="date" aria-label="Last day" value={to} onChange={(event) => setTo(event.target.value)} />
            </div>
          ) : (
            <div className="stepper" role="group" aria-label="Dates">
              <button onClick={() => step(-1)} aria-label={`Previous ${kind}`}>
                ←
              </button>
              <span>
                {isNow && <strong>This {kind}</strong>}{" "}
                {fullDate.formatRange(start, shiftDay(new Date(end), -1).getTime())}
              </span>
              <button onClick={() => step(1)} disabled={end > now} aria-label={`Next ${kind}`}>
                →
              </button>
            </div>
          )}
        </div>
        {hasAgents && (
          <div className="switch" role="group" aria-label="Whose time">
            <button aria-pressed={who === "person"} onClick={() => setWho("person")}>
              My time
            </button>
            <button aria-pressed={who === "agent"} onClick={() => setWho("agent")}>
              Agents
            </button>
          </div>
        )}
      </div>

      {mistake && (
        <p className="problem" role="alert">
          {mistake}
        </p>
      )}
      {!review && !mistake && <p className="muted">Loading…</p>}
      {review && (
        <>
          <div className="card figures">
            <div>
              <p>{who === "agent" ? "Agent time" : "Total time"}</p>
              <strong className="big">{formatDuration(sum.total)}</strong>
              {who === "agent" && <p className="muted">Not part of your time</p>}
            </div>
            {sum.toReview > 0 && <div className="ring-and-key">
              <svg
                className="ring"
                viewBox="0 0 80 80"
                width="80"
                height="80"
                role="img"
                aria-label={`${percent}% accepted`}
              >
                <circle cx="40" cy="40" r="33" pathLength="100" className="rest" />
                {percent > 0 && (
                  <circle
                    cx="40"
                    cy="40"
                    r="33"
                    pathLength="100"
                    className="part"
                    strokeDasharray={`${percent} 100`}
                    transform="rotate(-90 40 40)"
                  />
                )}
                <text x="40" y="46" textAnchor="middle">
                  {percent}%
                </text>
              </svg>
              <dl>
                <dt>
                  <span className="mark accepted" /> Accepted
                </dt>
                <dd>{formatDuration(sum.accepted)}</dd>
                <dt>
                  <span className="mark to-do" /> To accept
                </dt>
                <dd>{formatDuration(sum.toReview)}</dd>
              </dl>
            </div>}
            <div>
              <p>Days with time</p>
              <strong className="big">{days.length}</strong>
            </div>
            <div>
              <p>Average on those days</p>
              <strong className="big">{formatDuration(days.length ? sum.total / days.length : 0)}</strong>
            </div>
          </div>

          <div className="tabs" role="group" aria-label="Show time by">
            {(Object.keys(TABS) as Tab[]).map((name) => (
              <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
                {TABS[name]}
              </button>
            ))}
          </div>
          {parts.length === 0 ? (
            <p className="empty">There is no time in these dates.</p>
          ) : tab === "detail" ? (
            <Detail days={days} />
          ) : tab === "summary" ? (
            <Written
              key={`${start}-${end}-${who}`}
              text={summaryOf(parts, { start, end }, catalog, {
                notes: review.notes.filter((note) => note.actor.type === who),
                commits: who === "person" ? review.commits : [],
              })}
            />
          ) : (
            <Summary rows={tab === "key" || tab === "branch" ? rowsOf(parts, tab) : linkRowsOf(parts, tab, catalog)} sum={sum} />
          )}
          {tab in { client: 1, project: 1, task: 1 } && sum.toReview > 0 && (
            <p className="muted footnote">Time to accept is placed by what it is probably for. You decide when you accept it.</p>
          )}
          {review.rejected > 0 && (
            <p className="muted footnote">
              {review.rejected} {review.rejected === 1 ? "record is" : "records are"} not counted, because a device's
              clock ran ahead.
            </p>
          )}
        </>
      )}
    </>
  );
}

function Summary({ rows, sum }: { rows: ReportRow[]; sum: { accepted: number; toReview: number; total: number } }) {
  const most = Math.max(...rows.map((row) => row.total));
  const width = (time: number) => ({ width: `${(time / most) * 100}%` });
  // With nothing to accept, the two columns would only repeat the time.
  const waits = sum.toReview > 0;
  return (
    <div className="scroll framed">
      <table className="report">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Time</th>
            <th scope="col" className="bars" aria-hidden="true" />
            {waits && <th scope="col">Accepted</th>}
            {waits && <th scope="col">To accept</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">
                {row.to ? <To to={row.to}>{row.key}</To> : shortKey(row.key)}
                {row.branch && <span className="part">{row.branch}</span>}
              </th>
              <td>
                <strong>{formatDuration(row.total)}</strong>
              </td>
              <td
                className="bars"
                aria-hidden="true"
                title={waits ? `${formatDuration(row.accepted)} accepted, ${formatDuration(row.toReview)} to accept` : undefined}
              >
                <span className="stack">
                  {row.accepted > 0 && <span className="accepted" style={width(row.accepted)} />}
                  {row.toReview > 0 && <span className="to-do" style={width(row.toReview)} />}
                </span>
              </td>
              {waits && <td>{formatDuration(row.accepted)}</td>}
              {waits && <td>{formatDuration(row.toReview)}</td>}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td>{formatDuration(sum.total)}</td>
            <td className="bars" aria-hidden="true" />
            {waits && <td>{formatDuration(sum.accepted)}</td>}
            {waits && <td>{formatDuration(sum.toReview)}</td>}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** Text to send to someone. Changes stay on screen, since the time itself is what is saved. */
function Written({ text }: { text: string }) {
  const [edited, setEdited] = useState<string>();
  const [copied, setCopied] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const shown = edited ?? text;
  return (
    <div className="written">
      <textarea
        ref={box}
        aria-label="Written summary"
        value={shown}
        rows={Math.min(30, shown.split("\n").length + 1)}
        onChange={(event) => {
          setEdited(event.target.value);
          setCopied("");
        }}
      />
      <div className="group">
        <button
          className="primary"
          onClick={() => {
            box.current?.select();
            // Browsers only allow this on HTTPS and on this computer.
            const copying = navigator.clipboard?.writeText(shown) ?? Promise.reject(new Error());
            copying.then(() => setCopied("Copied"), () => setCopied("Selected. Copy it with your keyboard"));
          }}
        >
          Copy
        </button>
        {edited !== undefined && (
          <button className="link" onClick={() => setEdited(undefined)}>
            Start over
          </button>
        )}
        <span className="muted" role="status">
          {copied || "You can change the text before you copy it. Changes are not saved."}
        </span>
      </div>
    </div>
  );
}

function Detail({ days }: { days: { day: number; parts: Part[] }[] }) {
  return (
    <div className="scroll framed">
      <table className="report text-2 text-3">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">When</th>
            <th scope="col">Status</th>
            <th scope="col">Time</th>
          </tr>
        </thead>
        {days.map(({ day, parts }) => (
          <tbody key={day}>
            <tr className="day-row">
              <th scope="rowgroup" colSpan={3}>
                {longDate.format(day)}
              </th>
              <td>{formatDuration(sumOf(parts).total)}</td>
            </tr>
            {parts.map((part) => (
              <tr key={`${part.item.id}-${part.start}`}>
                <th scope="row">
                  {shortKey(part.item.context.key)}
                  <span className="part">
                    {[part.item.context.branch, part.item.actor.type === "agent" && `by ${part.item.actor.id}`]
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                  <span className="part">
                    <LinkText links={part.item} />
                  </span>
                </th>
                <td>{timesOf(part)}</td>
                <td>{isWaiting(part.item) ? "To accept" : "Accepted"}</td>
                <td>{formatDuration(part.end - part.start)}</td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}
