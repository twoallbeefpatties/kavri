import { formatDuration, shortKey, type Range, type WorkContext } from "@kavri/core";
import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Api, Me } from "./api.js";
import { shiftDay } from "./day.js";
import { initialsOf, monthName, narrowDay, shortDay, weekdayDate } from "./format.js";
import { Icon } from "./icons.js";
import { Heading, HoverCard, useAction } from "./ui.js";
import { ownTime } from "./week.js";
import { COLUMNS, nameOf, type Catalog, type Project, type SharedEntry, type Task } from "./work.js";

/** What every page can use. */
export interface Shared {
  api: Api;
  me: Me;
  now: number;
  /** The day this person's weeks start on, as `getDay` counts. Plans and reviews always go from Monday. */
  firstDay: number;
  catalog: Catalog;
  /** Repos and labels seen lately, and repos of projects that are shown by a shorter name. */
  known: readonly string[];
  /** Changes whenever something may have changed on the server. */
  stamp: unknown;
  /** Loads everything again. */
  refresh: () => Promise<void>;
  onFail: (error: unknown) => void;
  /** Says what a change did, with a way back if there is one. */
  tell: (text: string, undo?: () => Promise<unknown>) => void;
  startTimer: (context: WorkContext, taskId?: string) => void;
}
const SharedContext = createContext<Shared | undefined>(undefined);
export const SharedProvider = SharedContext.Provider;

export function useShared(): Shared & { manages: boolean; reviews: boolean } {
  const shared = useContext(SharedContext)!;
  const { permissions } = shared.me;
  return { ...shared, manages: permissions.includes("projects.manage"), reviews: permissions.includes("time.review") };
}

/** Loads something for a page, and again whenever the server may have changed. The key says what is asked for. */
export function useLoad<T>(key: string, load: (api: Api) => Promise<T>): T | undefined {
  const { api, stamp, onFail } = useShared();
  const [got, setGot] = useState<{ key: string; value: T }>();
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    let wanted = true;
    latest.current(api).then(
      (value) => wanted && setGot({ key, value }),
      (error: unknown) => wanted && onFail(error),
    );
    return () => {
      wanted = false;
    };
  }, [api, key, stamp, onFail]);
  return got?.key === key ? got.value : undefined;
}

/**
 * State that is still there after going back to this page, or loading it again. A link to the page starts afresh,
 * since the browser keeps this with its own history.
 */
export function useRemembered<Value>(key: string, first: Value | (() => Value)): [Value, (value: Value) => void] {
  const [value, setValue] = useState<Value>(() => {
    const kept = (history.state as Record<string, unknown> | null)?.[key];
    return kept === undefined ? (first instanceof Function ? first() : first) : (kept as Value);
  });
  const change = (next: Value) => {
    setValue(next);
    try {
      history.replaceState({ ...history.state, [key]: next }, "");
    } catch {
      // Some browsers refuse this when it happens very often. Then going back only forgets it.
    }
  };
  return [value, change];
}

/** Runs one change, shows the result everywhere, then does what comes next, such as closing the form. */
export function useChange() {
  const { api, refresh, onFail } = useShared();
  const { busy, problem, run } = useAction(onFail);
  const change = (work: () => Promise<unknown>, next?: () => void) =>
    void run(async () => {
      await work();
      await refresh();
      next?.();
    });
  return { api, busy, problem, change };
}

/** The last 30 days, up to the end of today. */
export function recentDays(now: number) {
  return { start: shiftDay(new Date(now), -29).getTime(), end: shiftDay(new Date(now), 1).getTime() };
}
/**
 * The time in a range that the numbers on a page add up: this person's own, the same as in Reports, and what others
 * submitted for review.
 */
export function useTime(range: Range): SharedEntry[] {
  const { me, now } = useShared();
  const loaded = useLoad(`time:${range.start}:${range.end}`, (api) => Promise.all([api.review(range.start, range.end), api.time(range)]));
  if (!loaded) return [];
  const [review, { entries }] = loaded;
  return [...ownTime(review, me.id, now), ...entries.filter(({ personId }) => personId !== me.id)];
}
export function useRecentTime() {
  const { now } = useShared();
  const range = recentDays(now);
  return { range, entries: useTime(range) };
}

/** Asks once more, since nothing brings a deleted record back. */
export function DeleteButton({ busy, onDelete }: { busy: boolean; onDelete: () => void }) {
  const [sure, setSure] = useState(false);
  return (
    <button type="button" className="danger" disabled={busy} onClick={() => (sure ? onDelete() : setSure(true))} onBlur={() => setSure(false)}>
      {sure ? "Delete for good" : "Delete"}
    </button>
  );
}

export const To = ({ to, children }: { to: string; children: ReactNode }) => (
  <a className="to" href={`#${to}`}>
    {children}
  </a>
);

/** Stands in for a picture. The name is always beside it, so screen readers skip it. */
export const Face = ({ name }: { name: string }) => (
  <span className="avatar small" aria-hidden="true">
    {initialsOf(name)}
  </span>
);

/** A person's name, which opens their page. */
export function PersonLink({ id }: { id: string | null | undefined }) {
  const { catalog } = useShared();
  const person = catalog.people.find((one) => one.id === id);
  if (!person) return <span className="muted">Nobody yet</span>;
  return (
    <span className="person">
      <Face name={person.name} />
      <HoverCard
        card={
          <>
            <strong>{person.name}</strong>
            <OpenTasks tasks={catalog.tasks.filter((task) => task.personId === person.id)} />
          </>
        }
      >
        <To to={`dashboards/${person.id}`}>{person.name}</To>
      </HoverCard>
    </span>
  );
}

const SOME_TASKS = 3;

/** The first few tasks that are not done, for a hover card. */
function OpenTasks({ tasks }: { tasks: readonly Task[] }) {
  const open = tasks.filter((task) => !task.archived && task.column !== "done");
  return (
    <>
      <span className="sub">{open.length === 0 ? "No open tasks" : open.length === 1 ? "1 open task" : `${open.length} open tasks`}</span>
      {open.slice(0, SOME_TASKS).map((task) => (
        <span key={task.id} className="card-task">
          <span>{task.name}</span> <span className="sub">{COLUMNS[task.column]}</span>
        </span>
      ))}
    </>
  );
}

/** A project's name, which opens its page. */
export function ProjectLink({ project }: { project: Project }) {
  const { catalog } = useShared();
  const about = [nameOf(catalog.clients, project.clientId), project.repos.map(shortKey).join(", ")].filter(Boolean).join(" · ");
  return (
    <HoverCard
      card={
        <>
          <strong>{project.name}</strong>
          {about && <span className="sub">{about}</span>}
          <OpenTasks tasks={catalog.tasks.filter((task) => task.projectId === project.id)} />
        </>
      }
    >
      <To to={`projects/${project.id}`}>{project.name}</To>
    </HoverCard>
  );
}

/** `text` names the columns that hold words, counted from 1. They line up on the left, and numbers on the right. */
export function Table(props: { head: string[]; children: ReactNode; plain?: boolean; text?: number[]; stack?: boolean }) {
  const { head, children, plain = false, text = [], stack = false } = props;
  const table = useRef<HTMLTableElement>(null);
  // On a phone a stacked table shows each row as a card, where a cell needs its heading beside it.
  useLayoutEffect(() => {
    if (!stack) return;
    for (const row of table.current?.tBodies[0]?.rows ?? []) {
      [...row.cells].forEach((cell, index) => {
        if (index > 0 && head[index]) cell.dataset.label = head[index];
      });
    }
  });
  return (
    <div className={`scroll framed${plain ? " plain" : ""}${stack ? " cards" : ""}`}>
      <table ref={table} className={textColumns(text)}>
        <thead>
          <tr>
            {head.map((name) => (
              <th key={name} aria-label={name ? undefined : "Actions"}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export const textColumns = (columns: number[]) => columns.map((column) => `text-${column}`).join(" ");

export function Meter({ part }: { part: number }) {
  return (
    <span className="meter" aria-hidden="true">
      <span style={{ width: `${Math.min(100, part * 100)}%` }} />
    </span>
  );
}

/** `children` go beside the number, such as the days it is made of. */
export const Figure = ({ name, value, children }: { name: string; value: string; children?: ReactNode }) => (
  <div className={children ? "with-chart" : undefined}>
    <div>
      <p>{name}</p>
      <p className="big">{value}</p>
    </div>
    {children}
  </div>
);

export interface DayTime {
  /** The start of the day. */
  day: number;
  accepted: number;
  toAccept?: number;
}

/** A bar for each day of a week. Time to accept lies on top, in the lighter color that Reports gives it. */
export function DayBars({ days }: { days: readonly DayTime[] }) {
  const most = Math.max(1, ...days.map(({ accepted, toAccept = 0 }) => accepted + toAccept));
  const textOf = ({ day, accepted, toAccept = 0 }: DayTime) =>
    `${shortDay(day)}: ${formatDuration(accepted + toAccept)}${toAccept > 0 ? `, ${formatDuration(toAccept)} of it to accept` : ""}`;
  return (
    <div className={days.length > 7 ? "day-bars many" : "day-bars"} role="img" aria-label={days.map(textOf).join("; ")}>
      {days.map((one) => (
        <span key={one.day} title={textOf(one)}>
          <span className="tower">
            {(one.toAccept ?? 0) > 0 && <span className="to-do" style={{ height: `${(one.toAccept! / most) * 100}%` }} />}
            {one.accepted > 0 && <span className="accepted" style={{ height: `${(one.accepted / most) * 100}%` }} />}
          </span>
          {days.length <= 7 ? narrowDay.format(one.day) : new Date(one.day).getDate() % 7 === 1 && <span className="date">{new Date(one.day).getDate()}</span>}
        </span>
      ))}
    </div>
  );
}

/** The most days that get a bar each. More of them are squares. */
export const MOST_BARS = 45;
const LEVELS = 4;

/** Every day of a longer time: bars for about a month, and a square for each day beyond that, a week in each column. */
export function DayMap({ days, firstDay }: { days: readonly DayTime[]; firstDay: number }) {
  const timeOf = ({ accepted, toAccept = 0 }: DayTime) => accepted + toAccept;
  const busiest = days.reduce((top, one) => (timeOf(one) > timeOf(top) ? one : top), days[0]!);
  const most = Math.max(1, timeOf(busiest));
  const about = `${days.filter((one) => timeOf(one) > 0).length} days with time. The most is ${formatDuration(timeOf(busiest))} on ${weekdayDate.format(busiest.day)}.`;
  if (days.length <= MOST_BARS) return <DayBars days={days} />;
  // The first column can start in the middle of a week, so its days keep their place.
  const before = (new Date(days[0]!.day).getDay() - firstDay + 7) % 7;
  return (
    <div className="scroll">
      <div className="day-map" role="img" aria-label={about}>
        {days.map((one, index) => {
          const place = index + before;
          const time = timeOf(one);
          const date = new Date(one.day);
          return (
            <Fragment key={one.day}>
              {(index === 0 ? date.getDate() <= 15 : date.getDate() === 1) && (
                <span className="month" style={{ gridColumn: `${Math.floor(place / 7) + 1} / span 4` }}>
                  {monthName.format(date)}
                </span>
              )}
              <span
                className={`level-${time > 0 ? Math.ceil((time / most) * LEVELS) : 0}`}
                style={{ gridColumn: Math.floor(place / 7) + 1, gridRow: (place % 7) + 2 }}
                title={`${weekdayDate.format(date)}: ${formatDuration(time)}`}
              />
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

/** The shape of what is coming. It shows only after a moment, so a fast answer never flashes. */
export const Loading = () => (
  <div className="loading">
    <span className="unseen">Loading…</span>
    <span className="bone short" />
    <span className="bone" />
    <span className="bone" />
    <span className="bone" />
  </div>
);

/** Nothing to show, and why. */
export const Empty = ({ children }: { children: ReactNode }) => (
  <div className="empty">
    <Icon name="empty" />
    <p>{children}</p>
  </div>
);

/** What there is to know about one thing, each with its name above it. What is empty is left out. */
export const Facts = ({ facts }: { facts: readonly (readonly [name: string, value: ReactNode])[] }) => (
  <dl className="card facts">
    {facts.map(
      ([name, value]) =>
        value && (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ),
    )}
  </dl>
);

/** The heading of a page, or of one thing on it with the way back. `hint` says what the page is for. */
export function PageHead(props: { title: string; hint?: ReactNode; back?: [to: string, name: string]; children?: ReactNode }) {
  const { title, hint, back, children } = props;
  return (
    <div className="page-head">
      <div>
        {back && (
          <p className="back">
            <span aria-hidden="true">←</span> <To to={back[0]}>{back[1]}</To>
          </p>
        )}
        {hint ? <Heading level="h1" title={title} hint={hint} /> : <h1>{title}</h1>}
      </div>
      <div className="group">{children}</div>
    </div>
  );
}

export const Missing = ({ to, name }: { to: string; name: string }) => (
  <>
    <PageHead title="Not found" back={[to, name]} />
    <p>It may have been deleted, or the address is wrong.</p>
  </>
);
