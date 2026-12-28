import { formatDuration, isWaiting, itemsOf, shortKey, type Range, type Review, type TimeEntry } from "@kavri/core";
import { useEffect, useRef, useState } from "react";
import { BulkBar } from "./bulk-bar.js";
import { dateText, fullDate, longDate, moneyText, timesOf } from "./format.js";
import {
  amountOf,
  chunksOf,
  csvOf,
  daysOf,
  filterParts,
  joinReviews,
  partsOf,
  periodOf,
  PERIODS,
  linkRowsOf,
  listedOf,
  NO_FILTER,
  NO_LINK,
  rowsOf,
  sumOf,
  summaryOf,
  type Filter,
  type Part,
  type PeriodKind,
  type ReportRow,
} from "./report.js";
import { dayOf, shiftDay } from "./day.js";
import { DrillRow, entryPlace, PickAll, Picking, withPicked } from "./drill.js";
import { LinkText } from "./links.js";
import { DayBars, DayMap, Empty, Loading, To, useRemembered, useShared } from "./shared.js";
import { choicesOf } from "./work.js";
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

/** `week` is a day of the week whose written summary should open, such as from the timesheet. */
export function ReportsPage({ week = "" }: { week?: string }) {
  const asked = /^\d{4}-\d{2}-\d{2}$/.test(week);
  const { api, now, firstDay, stamp, onFail, catalog } = useShared();
  const [kind, setKind] = useRemembered<Kind>("kind", "week");
  const [date, setDate] = useRemembered("date", () => (asked ? dayOf(week) : new Date()));
  const [from, setFrom] = useRemembered("from", "");
  const [to, setTo] = useRemembered("to", "");
  const [who, setWho] = useRemembered<"person" | "agent">("who", "person");
  const [tab, setTab] = useRemembered<Tab>("tab", asked ? "summary" : "key");
  const [filter, setFilter] = useRemembered("filter", NO_FILTER);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [loaded, setLoaded] = useState<Range & { review: Review }>();
  const latest = useRef(0);

  const custom = kind === "custom";
  const { start, end } = custom
    ? { start: dayOf(from).getTime(), end: shiftDay(dayOf(to), 1).getTime() }
    : periodOf(kind, date, firstDay);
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
  const sum = sumOf(parts, catalog);
  const days = daysOf(parts);
  // Filters are only on screen with the entries, so they count only there.
  const shown = tab === "detail" ? filterParts(parts, filter, catalog) : parts;
  const filtered = tab === "detail" && Object.values(filter).some(Boolean);
  // What is out of sight is never changed.
  const picked = tab === "summary" ? [] : entriesIn(shown).filter(({ id }) => selected.has(id));
  const percent = sum.total ? Math.round((sum.accepted / sum.total) * 100) : 0;
  const isNow = now >= start && now < end;

  /** Days without time too. */
  const everyDay = () => {
    const times = new Map(days.map(({ day, parts }) => [day, sumOf(parts)]));
    const all = [];
    for (let day = start; day < end; day = shiftDay(new Date(day), 1).getTime()) {
      all.push({ day, accepted: times.get(day)?.accepted ?? 0, toAccept: times.get(day)?.toReview ?? 0 });
    }
    return all;
  };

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
    if (!custom) setDate(new Date(periodOf(kind, date, firstDay, by).start));
  }
  function save() {
    // The mark at the start tells Excel that names are UTF-8.
    const url = URL.createObjectURL(new Blob(["\ufeff", csvOf(shown, catalog)], { type: "text/csv" }));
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
        <button onClick={save} disabled={shown.length === 0}>
          Export {filtered && "these "}for spreadsheet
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
      {!review && !mistake && <Loading />}
      {review && (
        <>
          <div className="card figures">
            <div className={kind === "week" && sum.total > 0 ? "main with-chart" : "main"}>
              <div>
                <p>{who === "agent" ? "Agent time" : "Total time"}</p>
                <strong className="big">{formatDuration(sum.total)}</strong>
                {who === "agent" && <p className="muted">Not part of your time</p>}
              </div>
              {kind === "week" && sum.total > 0 && (
                <DayBars
                  days={everyDay()}
                />
              )}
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
                <pattern id="to-accept" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <rect width="5" height="5" />
                  <path d="M0 0v5" />
                </pattern>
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
            <div className="side">
              <p>Days with time</p>
              <strong className="big">{days.length}</strong>
            </div>
            <div className="side">
              <p>Average of those</p>
              <strong className="big">{formatDuration(days.length ? sum.total / days.length : 0)}</strong>
            </div>
            {sum.amount > 0 && (
              <div>
                <p>Billable</p>
                <strong className="big">{moneyText(sum.amount, catalog.currency)}</strong>
              </div>
            )}
          </div>

          {kind !== "week" && sum.total > 0 && (
            <section className="card each-day">
              <h2>Each day</h2>
              <DayMap days={everyDay()} firstDay={firstDay} />
            </section>
          )}

          <div className="tabs" role="group" aria-label="Show time by">
            {(Object.keys(TABS) as Tab[]).map((name) => (
              <button key={name} aria-pressed={tab === name}
                onClick={() => {
                  setTab(name);
                  setSelected(new Set());
                }}
              >
                {TABS[name]}
              </button>
            ))}
          </div>
          {parts.length === 0 ? (
            <Empty>There is no time in these dates.</Empty>
          ) : tab === "detail" ? (
            <>
              <FilterBar filter={filter} onChange={setFilter} parts={shown} />
              {shown.length === 0 ? (
                <Empty>No entry matches.</Empty>
              ) : (
                <Detail days={daysOf(shown)} selected={selected} onSelect={setSelected} />
              )}
            </>
          ) : tab === "summary" ? (
            <Written
              key={`${start}-${end}-${who}`}
              text={summaryOf(parts, { start, end }, catalog, {
                notes: review.notes.filter((note) => note.actor.type === who),
                commits: who === "person" ? review.commits : [],
              })}
            />
          ) : (
            <Picking.Provider value={{ selected, onSelect: setSelected }}>
              <Summary key={tab} by={tab} rows={tab === "key" || tab === "branch" ? rowsOf(parts, tab, catalog) : linkRowsOf(parts, tab, catalog)} sum={sum} />
            </Picking.Provider>
          )}
          {tab in { client: 1, project: 1, task: 1 } && sum.toReview > 0 && (
            <p className="muted footnote">Time to accept is placed by what it is probably for.</p>
          )}
          {review.rejected > 0 && (
            <p className="muted footnote">
              {review.rejected} {review.rejected === 1 ? "record is" : "records are"} not counted, because a device's
              clock ran ahead.
            </p>
          )}
        </>
      )}
      {picked.length > 0 && <BulkBar key={tab} items={picked} onDone={() => setSelected(new Set())} />}
    </>
  );
}

/** The saved entries among these, once each, since one that crosses midnight has a part on both days. */
const entriesIn = (parts: readonly Part[]): TimeEntry[] => [
  ...new Map(parts.flatMap(({ item }) => (item.status === "draft" ? [] : [[item.id, item] as const]))).values(),
];

function FilterBar({ filter, onChange, parts }: { filter: Filter; onChange: (filter: Filter) => void; parts: readonly Part[] }) {
  const { catalog } = useShared();
  const count = new Set(parts.map(({ item }) => item.id)).size;
  const choice = (name: string, key: "projectId" | "workTypeId", none: string, list: readonly { id: string; name: string }[]) =>
    list.length > 0 && (
      <select aria-label={name} value={filter[key]} onChange={(event) => onChange({ ...filter, [key]: event.target.value })}>
        <option value="">Any {name.toLowerCase()}</option>
        <option value={NO_LINK}>{none}</option>
        {list.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    );
  return (
    <div className="board-bar" role="search">
      <input
        type="search"
        aria-label="Find entries"
        placeholder="Repo, branch, task…"
        value={filter.text}
        maxLength={200}
        onChange={(event) => onChange({ ...filter, text: event.target.value })}
      />
      {choice("Project", "projectId", "No project", choicesOf(catalog.projects, filter.projectId))}
      {choice("Work type", "workTypeId", "No work type", choicesOf(catalog.workTypes, filter.workTypeId))}
      <span className="muted" role="status">
        {count} {count === 1 ? "entry" : "entries"}, {formatDuration(sumOf(parts).total)}
      </span>
    </div>
  );
}

function Summary({ by, rows, sum }: { by: Tab; rows: ReportRow[]; sum: { accepted: number; toReview: number; total: number; amount: number } }) {
  const most = Math.max(...rows.map((row) => row.total));
  const width = (time: number) => ({ width: `${(time / most) * 100}%` });
  // With nothing to accept, the two columns would only repeat the time.
  const waits = sum.toReview > 0;
  /** A column of zeros hides the few numbers in it. */
  const some = (time: number) => (time > 0 ? formatDuration(time) : <span className="muted">–</span>);
  const { currency } = useShared().catalog;
  const paid = sum.amount > 0;
  const columns = 3 + (waits ? 2 : 0) + (paid ? 1 : 0);
  /** Beside other branches of the same repo, a row without one would look like a mistake. */
  const branchOf = (row: ReportRow) => row.branch ?? (rows.some(({ key, branch }) => key === row.key && branch) ? "No branch" : "");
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
            {paid && <th scope="col">Amount</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <DrillRow
              key={row.id}
              id={`${by} ${row.id}`}
              name={[shortKey(row.key), branchOf(row)].filter(Boolean).join(", ")}
              title={
                <>
                  {row.to ? <To to={row.to}>{row.key}</To> : shortKey(row.key)}
                  {branchOf(row) && <span className="part">{branchOf(row)}</span>}
                </>
              }
              entries={listedOf(row.parts)}
              columns={columns}
            >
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
              {waits && <td>{some(row.accepted)}</td>}
              {waits && <td>{some(row.toReview)}</td>}
              {paid && <td>{row.amount > 0 && moneyText(row.amount, currency)}</td>}
            </DrillRow>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td>{formatDuration(sum.total)}</td>
            <td className="bars" aria-hidden="true" />
            {waits && <td>{formatDuration(sum.accepted)}</td>}
            {waits && <td>{formatDuration(sum.toReview)}</td>}
            {paid && <td>{moneyText(sum.amount, currency)}</td>}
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

function Detail(props: { days: { day: number; parts: Part[] }[]; selected: ReadonlySet<string>; onSelect: (selected: ReadonlySet<string>) => void }) {
  const { days, selected, onSelect } = props;
  const { catalog } = useShared();
  const entries = entriesIn(days.flatMap(({ parts }) => parts));
  const paid = days.some(({ parts }) => sumOf(parts, catalog).amount > 0);
  // With nothing to accept, every row would say the same.
  const waits = days.some(({ parts }) => parts.some(({ item }) => isWaiting(item)));
  const money = (cents: number) => <td>{cents > 0 && moneyText(cents, catalog.currency)}</td>;
  return (
    <div className="scroll framed">
      <table className={waits ? "report text-2 text-3" : "report text-2"}>
        <thead>
          <tr>
            <th scope="col">
              <span className="pick">
                <PickAll
                  label="Select all shown"
                  ids={entries.map(({ id }) => id)}
                  selected={selected}
                  onSelect={(on) => onSelect(new Set(on ? entries.map(({ id }) => id) : []))}
                />
                Name
              </span>
            </th>
            <th scope="col">When</th>
            {waits && <th scope="col">Status</th>}
            <th scope="col">Time</th>
            {paid && <th scope="col">Amount</th>}
          </tr>
        </thead>
        {days.map(({ day, parts }) => {
          const sum = sumOf(parts, catalog);
          return (
            <tbody key={day}>
              <tr className="day-row">
                <th scope="rowgroup" colSpan={waits ? 3 : 2}>
                  {longDate.format(day)}
                </th>
                <td>{formatDuration(sum.total)}</td>
                {paid && money(sum.amount)}
              </tr>
              {parts.map((part) => {
                const { id, status, context, actor } = part.item;
                return (
                  <tr key={`${id}-${part.start}`}>
                    <th scope="row">
                      <span className="pick">
                        <input
                          type="checkbox"
                          aria-label={`Select ${shortKey(context.key)}, ${longDate.format(day)}, ${timesOf(part)}`}
                          title={status === "draft" ? "It can be changed once it is saved" : undefined}
                          disabled={status === "draft"}
                          checked={selected.has(id)}
                          onChange={(event) => onSelect(withPicked(selected, [id], event.target.checked))}
                        />
                        <span>
                          {shortKey(context.key)}
                          <span className="beside">{[context.branch, actor.type === "agent" && `by ${actor.id}`].filter(Boolean).join(", ")}</span>
                          <span className="part">
                            <LinkText links={part.item} />
                          </span>
                        </span>
                      </span>
                    </th>
                    <td>
                      <To to={entryPlace({ id, day })}>{timesOf(part)}</To>
                    </td>
                    {waits && <td>{isWaiting(part.item) ? <span className="badge waiting">To accept</span> : <span className="muted">Accepted</span>}</td>}
                    <td>{formatDuration(part.end - part.start)}</td>
                    {paid && money(amountOf(part, catalog))}
                  </tr>
                );
              })}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}
