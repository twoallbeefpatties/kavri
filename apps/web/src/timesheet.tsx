import {
  dayRange,
  formatDuration,
  itemsOf,
  shortKey,
  total,
  type Item,
  type Range,
  type Review,
  type TimeEntry,
  type Timer,
  type WorkContext,
} from "@kavri/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { AccountMenu } from "./account-menu.js";
import { newId, SignedOutError, type Api, type Me } from "./api.js";
import { Customize } from "./customize.js";
import { Calendar, DayStrip, WeekTable } from "./calendar.js";
import { DayList } from "./day-list.js";
import {
  dayOf,
  decide,
  mergedEntry,
  planMerge,
  planSave,
  shiftDay,
  splitItem,
  undoOf,
  type Change,
  type SavePlan,
  type TimeFields,
} from "./day.js";
import { Icon } from "./icons.js";
import { dateAndClock, longDate, timesOf, weekText } from "./format.js";
import { mayOpen, type Look } from "./look.js";
import { ClientsPage, ProjectsPage } from "./clients.js";
import { DashboardsPage } from "./dashboards.js";
import { DevicesPage } from "./devices.js";
import { ForecastPage } from "./forecast.js";
import { MergeBar } from "./merge-bar.js";
import { ReportsPage } from "./reports.js";
import { ReviewBar, ReviewPage } from "./review.js";
import { ProfilePage, SettingsPage } from "./settings.js";
import { SharedProvider, type Shared } from "./shared.js";
import { Sidebar } from "./sidebar.js";
import { SplitForm } from "./split-form.js";
import { TasksPage } from "./tasks.js";
import { TeamPage } from "./team.js";
import { TimeForm, type Editing } from "./time-form.js";
import { TimeOffPage } from "./time-off.js";
import { TimerPanel, useTimerMarks } from "./timer.js";
import { usePlace } from "./use-look.js";
import { liveItems, overlapping, recentRange, tonesOf, weekOf } from "./week.js";
import { linksOf, mondayText, NOTHING, reviewOver, type Catalog, type ProjectReview } from "./work.js";

type View = "calendar" | "week" | "day";
const VIEWS = { calendar: "Calendar", week: "Week", day: "Day" };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

interface Loaded {
  weekStart: number;
  week: Review;
  recent: Review;
  running?: Timer;
  last?: Timer;
  catalog: Catalog;
  /** This person's, for the week on screen. */
  reviews: ProjectReview[];
}

/** Says what a change did, with the way back when there is one. */
interface Message {
  text: string;
  changes?: Change[];
}

const isMine = (item: { actor: Item["actor"] }) => item.actor.type === "person";
const problemOf = (plan: Exclude<SavePlan, { change: unknown }>) => {
  if (plan.problem !== "overlap") {
    return plan.problem === "order" ? "The end must be later than the start." : "That time has not happened yet.";
  }
  const name = `${shortKey(plan.with.context.key)}, ${timesOf(plan.with)}`;
  return plan.with.status === "deleted"
    ? `This overlaps time you deleted: ${name}. Undo that first, in the Day view.`
    : `This overlaps ${name}.`;
};
const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong.");

/** The whole signed-in page. It holds the timer and changes to time, which work from anywhere in it. */
export function TimesheetPage(props: {
  api: Api;
  me: Me;
  onMe: (me: Me) => void;
  look: Look;
  onLook: (changes: Partial<Look>) => void;
  onSignOut: (message?: string) => void;
}) {
  const { api, me, look, onLook, onSignOut } = props;
  const { place: asked, item } = usePlace();
  const place = asked !== "settings" && asked !== "profile" && !mayOpen(asked, me.permissions) ? "timesheet" : asked;
  const [customizing, setCustomizing] = useState(false);
  // Seven columns do not fit a phone.
  const [view, setView] = useState<View>(() => (window.matchMedia("(max-width: 44rem)").matches ? "day" : "calendar"));
  const [date, setDate] = useState(() => new Date());
  const [now, setNow] = useState(Date.now);
  const [loaded, setLoaded] = useState<Loaded>();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<Editing>();
  const [splitting, setSplitting] = useState<Item>();
  const [formProblem, setFormProblem] = useState("");
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const latest = useRef(0);
  const sendMark = useTimerMarks(api);

  const today = dayRange(new Date(now));
  const days = weekOf(date);
  const week: Range = { start: days[0]!.start, end: days[6]!.end };
  const day = dayRange(date);
  const recent = recentRange(new Date(now));
  const isThisWeek = today.start >= week.start && today.start < week.end;

  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof SignedOutError) onSignOut(error.message);
      else setProblem(messageOf(error));
    },
    [onSignOut],
  );

  const signOut = () => void api.signOut().then(() => onSignOut(), fail);

  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const monday = mondayText(new Date(week.start));
      const [weekReview, recentReview, timer, catalog, { reviews }] = await Promise.all([
        api.review(week.start, week.end),
        api.review(recent.start, recent.end),
        api.timer(),
        api.catalog(),
        api.reviews(monday, monday),
      ]);
      // Moving quickly between weeks can bring answers back out of order.
      if (request !== latest.current) return;
      setLoaded({ weekStart: week.start, week: weekReview, recent: recentReview, ...timer, catalog, reviews: reviews.filter((one) => one.personId === me.id) });
      setNow(Date.now());
      setProblem("");
    } catch (error) {
      if (request === latest.current) fail(error);
    }
  }, [api, week.start, week.end, recent.start, recent.end, me.id, fail]);

  useEffect(() => {
    void load();
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    // Other devices record time and stop timers too.
    const poll = setInterval(refresh, MINUTE);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(poll);
      window.removeEventListener("focus", refresh);
    };
  }, [load]);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    if (!message) return;
    const hide = setTimeout(() => setMessage(undefined), 15_000);
    return () => clearTimeout(hide);
  }, [message]);

  useEffect(() => {
    // Other pages link to a day here, such as #timesheet/2026-12-21.
    if (place !== "timesheet" || !/^\d{4}-\d{2}-\d{2}$/.test(item)) return;
    go(dayOf(item), "day");
  }, [place, item]);

  function go(to: Date, next: View = view) {
    // There is nothing to see after today, apart from the rest of this week.
    const lastDay = weekOf(new Date())[6]!.start;
    setDate(to.getTime() > lastDay ? new Date() : to);
    setView(next);
    setSelected(new Set());
    setProblem("");
  }

  /** Runs a change, then reloads so the page always shows what the server saved. */
  async function change(work: () => Promise<Message | undefined>) {
    setBusy(true);
    setMessage(undefined);
    let failure: unknown;
    try {
      setMessage(await work());
      setSelected(new Set());
      setEditing(undefined);
    } catch (error) {
      failure = error;
    }
    await load();
    if (failure && editing && !(failure instanceof SignedOutError)) setFormProblem(messageOf(failure));
    else if (failure) fail(failure);
    setBusy(false);
  }

  const review = loaded?.weekStart === week.start ? loaded.week : undefined;
  const items = review ? itemsOf(review) : [];
  const scope = view === "day" ? day : week;
  const inScope = overlapping(items, scope);
  const reviews = review ? loaded!.reviews : [];
  const reviewOf = (item: Item) => reviewOver(item, reviews);
  // Time on a project whose week was submitted has to wait until it comes back.
  const drafts = inScope.filter((item) => item.status === "draft" && isMine(item) && !reviewOf(item));
  const decided = inScope.filter((item): item is TimeEntry => item.status !== "draft");
  const corrected = decided.filter((item) => item.corrected).length;
  const mine = items.filter((item) => isMine(item) && item.status !== "deleted");
  const live = review ? liveItems(review, now).filter(isMine) : [];
  const agentTime = total(
    items.filter((item) => !isMine(item)),
    week,
  );
  const dayItems = overlapping(items, day);
  const picked = dayItems.filter((item) => item.status !== "deleted" && selected.has(item.id));
  const plan = planMerge(picked, items);

  const recentMine = loaded ? [...itemsOf(loaded.recent), ...liveItems(loaded.recent, now)].filter(isMine) : [];
  const sums: [string, Range][] = [
    ["Today", today],
    ["Yesterday", dayRange(shiftDay(new Date(now), -1))],
    ["This week", { start: weekOf(new Date(now))[0]!.start, end: today.end }],
    ["This month", { start: dayRange(new Date(new Date(now).setDate(1))).start, end: today.end }],
  ];

  const known = [
    ...new Set(
      [loaded?.running, loaded?.last, ...items, ...(loaded ? itemsOf(loaded.recent) : [])].flatMap((item) =>
        item ? [item.context.key] : [],
      ),
    ),
  ];

  const tones = tonesOf(known);

  const acceptAll = (all: readonly Item[]) =>
    change(async () => {
      const changes: Change[] = [];
      try {
        for (const draft of all) {
          const saved = decide(draft, { status: "accepted" }, newId);
          await api.save(saved);
          changes.push({ saved, before: [] });
        }
      } catch (error) {
        // What was saved before the problem can still be taken back.
        if (changes.length > 0) setMessage({ text: `Accepted ${changes.length} of ${all.length}`, changes });
        throw error;
      }
      return { text: all.length === 1 ? "Accepted" : `Accepted all ${all.length}`, changes };
    });

  const decideOn = (item: Item, status: TimeEntry["status"]) =>
    change(async () => {
      const saved = decide(item, { status }, newId);
      await api.save(saved);
      return {
        text: status === "accepted" ? "Accepted" : "Deleted",
        changes: [{ saved, before: item.status === "draft" ? [] : [item] }],
      };
    });

  const undoEntry = (entry: TimeEntry) =>
    change(async () => {
      await api.undo(entry.id);
      return { text: "Decision removed", changes: [{ before: [entry] }] };
    });

  const eraseEntry = (entry: TimeEntry) =>
    change(async () => {
      await api.eraseEntry(entry.id);
      return { text: "Deleted for good" };
    });

  const takeBack = (changes: Change[]) =>
    change(async () => {
      for (const { remove, restore } of [...changes].reverse().map(undoOf)) {
        for (const id of remove) await api.undo(id);
        for (const entry of restore) await api.save(entry);
      }
      return { text: "Undone" };
    });

  const fillGap = (gap: Range, like: Item) =>
    change(async () => {
      const plan = planSave(undefined, { context: like.context, links: linksOf(like), ...gap }, items, {
        now: Date.now(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        newId,
      });
      if (!("change" in plan)) throw new Error(problemOf(plan));
      await api.save(plan.change.saved, plan.replaces);
      return { text: `Counted ${formatDuration(gap.end - gap.start)} as ${shortKey(like.context.key)}`, changes: [plan.change] };
    });

  const split = (item: Item, at: number, second: Parameters<typeof splitItem>[2]) => {
    setSplitting(undefined);
    return change(async () => {
      const [first, rest] = splitItem(item, at, second, newId);
      const changes: Change[] = [{ saved: first, before: item.status === "draft" ? [] : [item] }];
      // The first part goes first, to make room for the second.
      await api.save(first);
      try {
        await api.save(rest);
      } catch (error) {
        setMessage({ text: "Only the first part was saved", changes });
        throw error;
      }
      return { text: "Split in two", changes: [...changes, { saved: rest, before: [] }] };
    });
  };

  const startTimer = (context: WorkContext, taskId?: string) =>
    change(async () => {
      await sendMark(context, taskId);
      return { text: `Timer started for ${shortKey(context.key)}` };
    });
  const stopTimer = () =>
    change(async () => {
      await sendMark();
      return { text: "Timer stopped. Its time is ready to accept." };
    });

  async function saveTime(fields: TimeFields) {
    setBusy(true);
    setFormProblem("");
    try {
      if (fields.end > fields.start) {
        // The day in the form can be one that is not on screen.
        const around = itemsOf(await api.review(fields.start, fields.end));
        const plan = planSave(editing?.item, fields, around, {
          now: Date.now(),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          newId,
        });
        if ("change" in plan) {
          await api.save(plan.change.saved, plan.replaces);
          const took =
            plan.covered >= MINUTE ? `. It covers ${formatDuration(plan.covered)} that was recorded then` : "";
          setMessage({ text: (editing?.item ? "Saved" : "Time added") + took, changes: [plan.change] });
          setEditing(undefined);
          await load();
        } else {
          setFormProblem(problemOf(plan));
        }
      } else {
        setFormProblem(problemOf({ problem: "order" }));
      }
    } catch (error) {
      if (error instanceof SignedOutError) onSignOut(error.message);
      else setFormProblem(messageOf(error));
    }
    setBusy(false);
  }

  const edit = (next: Editing) => {
    setFormProblem("");
    setMessage(undefined);
    setEditing(next);
  };
  /** The last hour of today, or a morning hour on an earlier day. */
  const addTime = () => {
    const shown = view === "day" ? day : isThisWeek ? today : week;
    const minute = Math.floor(Date.now() / MINUTE) * MINUTE;
    const start = shown.start >= today.start ? Math.max(today.start, minute - HOUR) : new Date(shown.start).setHours(9);
    edit({ start, end: shown.start >= today.start ? minute : start + HOUR });
  };

  const weekProps = { days, items: mine, live, tones, now, onOpenDay: (to: Range) => go(new Date(to.start), "day") };

  const alert = problem && (
    <p className="problem" role="alert">
      {problem} <button onClick={() => void load()}>Reload</button>
    </p>
  );

  const shared: Shared = {
    api,
    me,
    now,
    catalog: loaded?.catalog ?? NOTHING,
    known,
    stamp: loaded,
    refresh: load,
    onFail: fail,
    startTimer,
  };
  const pages = {
    review: <ReviewPage />,
    reports: <ReportsPage />,
    dashboards: <DashboardsPage key={item} item={item} />,
    forecast: <ForecastPage />,
    timeoff: <TimeOffPage />,
    clients: <ClientsPage key={item} item={item} />,
    projects: <ProjectsPage key={item} item={item} />,
    tasks: <TasksPage item={item} />,
  };

  const page = (
    <div className={look.collapsed ? "app collapsed" : "app"}>
      <Sidebar
        place={place}
        look={look}
        permissions={me.permissions}
        onCollapse={(collapsed) => onLook({ collapsed })}
        onCustomize={() => setCustomizing(true)}>
        <TimerPanel
          running={loaded?.running}
          last={loaded?.last}
          known={known}
          busy={busy || !loaded}
          onStart={startTimer}
          onStop={stopTimer}
          onAdd={addTime}
        />
        <AccountMenu me={me} place={place} onSignOut={signOut} />
      </Sidebar>

      <main>
        {place !== "timesheet" && alert}
        {place in pages && (loaded ? pages[place as keyof typeof pages] : !problem && <p className="muted">Loading…</p>)}
        {place === "devices" && <DevicesPage api={api} now={now} onFail={fail} />}
        {place === "team" && <TeamPage api={api} me={me} onFail={fail} />}
        {place === "settings" && <SettingsPage look={look} onChange={onLook} onMe={props.onMe} />}
        {place === "profile" && (
          <ProfilePage api={api} me={me} onMe={props.onMe} onSignOut={signOut} onFail={fail} />
        )}
        {place === "timesheet" && (
          <>
            <div className="page-head">
              <h1>Timesheet</h1>
              <div className="switch" role="group" aria-label="View">
                {(Object.keys(VIEWS) as View[]).map((name) => (
                  <button key={name} aria-pressed={view === name} onClick={() => go(date, name)}>
                    {VIEWS[name]}
                  </button>
                ))}
              </div>
            </div>

            <div className="bar">
              <div className="group">
                <button className="primary" onClick={addTime}>
                  <Icon name="add" /> Add time
                </button>
                <div className="stepper" role="group" aria-label="Week">
                  <button onClick={() => go(shiftDay(date, -7))} aria-label="Previous week">
                    ←
                  </button>
                  <span>
                    {isThisWeek && <strong>This week</strong>} {weekText(days)}
                  </span>
                  <button onClick={() => go(shiftDay(date, 7))} disabled={isThisWeek} aria-label="Next week">
                    →
                  </button>
                </div>
                {!isThisWeek && (
                  <button className="link" onClick={() => go(new Date())}>
                    Back to this week
                  </button>
                )}
              </div>
              {loaded && (
                <dl className="sums">
                  {sums.map(([name, range]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>{formatDuration(total(recentMine, range))}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>

            {alert}
            {!review && !problem && <p className="muted">Loading…</p>}
            {review && review.rejected > 0 && (
              <div className="notice">
                {review.rejected} {review.rejected === 1 ? "record is" : "records are"} not counted, because the
                device's clock was ahead of the server's. Check the clock on that device, then add the time by hand.
                {review.setAside && (
                  <ul>
                    {review.setAside.map(({ device, count, start, end, aheadMs }) => (
                      <li key={`${device}-${start}`}>
                        {device}: {count} from {dateAndClock.format(start)} to {dateAndClock.format(end)}, up to{" "}
                        {formatDuration(aheadMs)} ahead
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {drafts.length > 0 && (
              <div className="to-review">
                <span>
                  <strong>{drafts.length}</strong> to accept, {formatDuration(total(drafts, scope))} in all.
                  {view === "calendar" && " They have a dashed outline until you accept them."}
                </span>
                <button className="primary" disabled={busy} onClick={() => acceptAll(drafts)}>
                  Accept all
                </button>
              </div>
            )}

            {review && <ReviewBar week={week} items={items} reviews={reviews} />}

            {review && view === "calendar" && (
              <Calendar {...weekProps} onEdit={(item) => edit({ item })} onAdd={(start, end) => edit({ start, end })} />
            )}
            {review && view === "week" && <WeekTable {...weekProps} />}
            {review && view === "day" && (
              <>
                <DayStrip {...weekProps} selected={day.start} />
                <h2 className="day-title">{longDate.format(day.start)}</h2>
                <DayList
                  day={day}
                  items={dayItems}
                  live={overlapping(live, day)}
                  tones={tones}
                  notes={review.notes.filter((note) => note.at >= day.start && note.at < day.end)}
                  commits={review.commits.filter((commit) => commit.at >= day.start && commit.at < day.end)}
                  away={review.away ?? []}
                  returns={review.returns ?? []}
                  running={review.running.filter((timer) => timer.start < day.end && now > day.start)}
                  selected={selected}
                  reviewOf={reviewOf}
                  busy={busy}
                  onSelect={(id, on) => {
                    const next = new Set(selected);
                    if (on) next.add(id);
                    else next.delete(id);
                    setSelected(next);
                  }}
                  onEdit={(item) => edit({ item })}
                  onSplit={(item) => {
                    setMessage(undefined);
                    setSplitting(item);
                  }}
                  onFill={fillGap}
                  onAdd={(gap) => edit(gap)}
                  onDecide={decideOn}
                  onAcceptAll={acceptAll}
                  onUndo={undoEntry}
                  onErase={eraseEntry}
                  onStart={startTimer}
                  onStop={stopTimer}
                />
              </>
            )}

            {review && decided.length > 0 && (
              <p className="muted footnote">
                {corrected} of {decided.length} decided {view === "day" ? "on this day" : "this week"} needed a fix.
              </p>
            )}
            {review && view !== "day" && agentTime > 0 && (
              <p className="muted footnote">
                Agents worked {formatDuration(agentTime)} in this week. That is not part of your time. Open a day to
                accept it.
              </p>
            )}
          </>
        )}
      </main>

      <div className="message" role="status">
        {message && (
          <p>
            {message.text}
            {message.changes && (
              <button disabled={busy} onClick={() => takeBack(message.changes!)}>
                Undo
              </button>
            )}
          </p>
        )}
      </div>

      {customizing && <Customize look={look} permissions={me.permissions} onChange={onLook} onClose={() => setCustomizing(false)} />}
      {editing && (
        <TimeForm
          editing={editing}
          known={known}
          busy={busy}
          problem={formProblem}
          fixed={editing.item?.status === "accepted" && reviewOf(editing.item) !== undefined}
          onSave={saveTime}
          onDelete={() => editing.item && void decideOn(editing.item, "deleted")}
          onClose={() => setEditing(undefined)}
        />
      )}

      {splitting && (
        <SplitForm
          item={splitting}
          known={known}
          busy={busy}
          onSplit={(at, second) => void split(splitting, at, second)}
          onClose={() => setSplitting(undefined)}
        />
      )}

      {picked.length > 0 && view === "day" && place === "timesheet" && (
        <MergeBar
          key={picked.map((item) => item.id).join()}
          count={picked.length}
          plan={plan}
          busy={busy}
          onCancel={() => setSelected(new Set())}
          onMerge={(context) => {
            if (!plan) return;
            const { entry, replaces } = mergedEntry(plan, context, newId);
            void change(async () => {
              await api.save(entry, replaces);
              const before = plan.covered.filter((item): item is TimeEntry => item.status !== "draft");
              return { text: "Merged", changes: [{ saved: entry, before }] };
            });
          }}
        />
      )}
      <datalist id="labels">
        {known.map((key) => (
          <option key={key} value={shortKey(key)} />
        ))}
      </datalist>
    </div>
  );
  return <SharedProvider value={shared}>{page}</SharedProvider>;
}
