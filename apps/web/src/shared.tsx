import type { Range, WorkContext } from "@kavri/core";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Api, Me } from "./api.js";
import { shiftDay } from "./day.js";
import { Heading, useAction } from "./ui.js";
import { ownTime } from "./week.js";
import type { Catalog, SharedEntry } from "./work.js";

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

/** A person's name, which opens their page. */
export function PersonLink({ id }: { id: string | null | undefined }) {
  const person = useShared().catalog.people.find((one) => one.id === id);
  return person ? <To to={`dashboards/${person.id}`}>{person.name}</To> : <>Nobody yet</>;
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

export const Figure = ({ name, value }: { name: string; value: string }) => (
  <div>
    <p>{name}</p>
    <p className="big">{value}</p>
  </div>
);

/** The heading of a page, or of one thing on it with the way back. `hint` says what the page is for. */
export function PageHead(props: { title: string; hint?: ReactNode; back?: [to: string, name: string]; children?: ReactNode }) {
  const { title, hint, back, children } = props;
  return (
    <div className="page-head">
      {hint ? <Heading level="h1" title={title} hint={hint} /> : <h1>{title}</h1>}
      <div className="group">
        {back && <To to={back[0]}>{back[1]}</To>}
        {children}
      </div>
    </div>
  );
}

export const Missing = ({ to, name }: { to: string; name: string }) => (
  <>
    <PageHead title="Not found" back={[to, name]} />
    <p>It may have been deleted, or the address is wrong.</p>
  </>
);
