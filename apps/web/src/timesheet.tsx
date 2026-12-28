import {
  dayRange,
  formatDuration,
  isWaiting,
  itemsOf,
  shortKey,
  total,
  type Commit,
  type Item,
  type Links,
  type Note,
  type Range,
  type Review,
  type TimeEntry,
  type Timer,
  type WorkContext,
} from "@kavri/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { AccountMenu } from "./account-menu.js";
import { newId, SignedOutError, UnreachableError, type Api, type Me } from "./api.js";
import { AuditPage } from "./audit.js";
import { Calendar, DayStrip, WeekTable } from "./calendar.js";
import { DayList } from "./day-list.js";
import {
  dayOf,
  decide,
  keyStep,
  mergedEntry,
  planMerge,
  planSave,
  shiftDay,
  splitItem,
  undoOf,
  type Change,
  type MergePlan,
  type SavePlan,
  type TimeFields,
} from "./day.js";
import { Icon } from "./icons.js";
import { dateAndClock, dateText, longDate, timesOf, weekText } from "./format.js";
import { mayOpen, tabTitle, timerText, type Look } from "./look.js";
import { ClientsPage, ProjectsPage } from "./clients.js";
import { DashboardsPage } from "./dashboards.js";
import { DevicesPage } from "./devices.js";
import { ForecastPage } from "./forecast.js";
import { GapsLine } from "./gaps.js";
import { LastWeek } from "./last-week.js";
import { BulkBar } from "./bulk-bar.js";
import { MergeBar } from "./merge-bar.js";
import { QuietNotice } from "./quiet-notice.js";
import { UpdateNotice } from "./update-notice.js";
import { ReportsPage } from "./reports.js";
import { ReviewBars, ReviewPage } from "./review.js";
import { onPhone, PhoneScreen, useSimple } from "./phone-screen.js";
import { ProfilePage, SettingsPage } from "./settings.js";
import { Loading, SharedProvider, type Shared } from "./shared.js";
import { Reminders } from "./reminder-card.js";
import { Sidebar } from "./sidebar.js";
import { Switcher } from "./switcher-dialog.js";
import { SplitForm } from "./split-form.js";
import { TasksPage } from "./tasks.js";
import { TeamPage } from "./team.js";
import { TimeForm, type Editing } from "./time-form.js";
import { correctionMark, TimerPanel, useTimerMarks, type Correction } from "./timer.js";
import { Dialog, fieldsOf, Hint, messageOf, Problem, useAction } from "./ui.js";
import { usePlace } from "./use-look.js";
import { liveItems, overlapping, recentRange, tonesOf, weekOf, workDays } from "./week.js";
import { linksOf, mondaysIn, mondayText, NOTHING, reviewOver, weekRange, type Catalog, type ProjectReview } from "./work.js";

type View = "calendar" | "week" | "day";
const VIEWS = { calendar: "Calendar", week: "Week", day: "Day" };
/** What is on screen, kept in the browser's history. */
interface Sheet {
  view: View;
  /** Empty for today. */
  day: string;
}
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A network that is just waking up gets this long before anything is said. */
const PATIENCE_MS = 6_000;
const RETRY_MS = 2_000;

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
  /** Undoes a change to a note or commit. */
  correction?: Correction;
  /** Undoes anything else. */
  undo?: () => Promise<unknown>;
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
  const { firstDay } = look;
  const { place: asked, item, marked, moves } = usePlace();
  const place = asked !== "settings" && asked !== "profile" && !mayOpen(asked, me.permissions) ? "timesheet" : asked;
  const [simple, setSimple] = useSimple();
  // Links to anything else, such as one day or a project, still open it.
  const onSimple = simple && place === "timesheet" && !item;
  // Seven columns do not fit a phone.
  const [view, setView] = useState<View>(() => (window.matchMedia("(max-width: 44rem)").matches ? "day" : "calendar"));
  const [date, setDate] = useState(() => new Date());
  const [now, setNow] = useState(Date.now);
  const [loaded, setLoaded] = useState<Loaded>();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [merging, setMerging] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [editing, setEditing] = useState<Editing>();
  const [splitting, setSplitting] = useState<Item>();
  const [noteEditing, setNoteEditing] = useState<Note>();
  const [formProblem, setFormProblem] = useState("");
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const latest = useRef(0);
  const datePicker = useRef<HTMLInputElement>(null);
  const sendMark = useTimerMarks(api);

  const today = dayRange(new Date(now));
  const askedDays = weekOf(date, firstDay);
  const askedWeek: Range = { start: askedDays[0]!.start, end: askedDays[6]!.end };
  // The whole of each week that can be sent for review, which reaches further when a week here does not start on Monday.
  const mondays = mondaysIn(askedWeek);
  const toLoad: Range = { start: weekRange(mondays[0]!).start, end: weekRange(mondays.at(-1)!).end };
  // Until another week arrives, the one that is loaded stays on screen, so the page does not jump.
  const stale = loaded !== undefined && loaded.weekStart !== askedWeek.start;
  const lastShown = useRef(date);
  if (!stale) lastShown.current = date;
  const shownDate = stale ? lastShown.current : date;
  const days = weekOf(shownDate, firstDay);
  const week: Range = { start: days[0]!.start, end: days[6]!.end };
  const day = dayRange(shownDate);
  const recent = recentRange(new Date(now), firstDay);
  const isThisWeek = today.start >= askedWeek.start && today.start < askedWeek.end;

  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof SignedOutError) onSignOut(error.message);
      else setProblem(messageOf(error));
    },
    [onSignOut],
  );

  const tell = useCallback((text: string, undo?: () => Promise<unknown>) => setMessage({ text, ...(undo && { undo }) }), []);

  const signOut = () => void api.signOut().then(() => onSignOut(), fail);

  /** False if the server could not be reached. `patient` says whether to keep that quiet for now. */
  const load = useCallback(async (patient?: () => boolean): Promise<boolean> => {
    const request = ++latest.current;
    try {
      const [weekReview, recentReview, timer, catalog, { reviews }] = await Promise.all([
        api.review(toLoad.start, toLoad.end),
        api.review(recent.start, recent.end),
        api.timer(),
        api.catalog(),
        api.reviews(mondayText(new Date(toLoad.start)), mondayText(new Date(toLoad.end - 1))),
      ]);
      // Moving quickly between weeks can bring answers back out of order.
      if (request !== latest.current) return true;
      setLoaded({ weekStart: askedWeek.start, week: weekReview, recent: recentReview, ...timer, catalog, reviews: reviews.filter((one) => one.personId === me.id) });
      setNow(Date.now());
      setProblem("");
    } catch (error) {
      if (request !== latest.current) return true;
      const away = error instanceof UnreachableError;
      if (!away || !patient?.()) fail(error);
      return !away;
    }
    return true;
  }, [api, askedWeek.start, toLoad.start, toLoad.end, recent.start, recent.end, me.id, fail]);
  // Someone can go to another week while a change is saved, and then that week has to be loaded, not the one before.
  const loader = useRef(load);
  loader.current = load;
  const reload = () => loader.current();

  useEffect(() => {
    let since: number | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    const look = async () => {
      clearTimeout(retry);
      const began = (since ??= Date.now());
      const reached = await load(() => Date.now() - began < PATIENCE_MS);
      if (over) return;
      if (reached) {
        since = undefined;
        return;
      }
      clearTimeout(retry);
      retry = setTimeout(refresh, RETRY_MS);
    };
    const refresh = () => {
      if (document.visibilityState === "visible") void look();
    };
    /** Someone is back, perhaps after hours of sleep, so what failed before that says nothing. */
    const back = () => {
      since = undefined;
      refresh();
    };
    void look();
    // Other devices record time and stop timers too.
    const poll = setInterval(refresh, MINUTE);
    window.addEventListener("focus", back);
    window.addEventListener("online", back);
    return () => {
      over = true;
      clearInterval(poll);
      clearTimeout(retry);
      window.removeEventListener("focus", back);
      window.removeEventListener("online", back);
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
    if (place !== "timesheet") return;
    // Going back finds the view and week that a link led away from.
    const left = (history.state as { sheet?: Sheet } | null)?.sheet;
    if (left && left.view in VIEWS) show(left.day ? dayOf(left.day) : new Date(), left.view);
    // Other pages link to a day here, such as #timesheet/2026-12-21.
    else if (/^\d{4}-\d{2}-\d{2}$/.test(item)) show(dayOf(item), "day");
  }, [place, item, moves]);

  const timerStart = loaded?.running?.start;
  useEffect(() => {
    document.title = tabTitle(place, timerStart === undefined ? undefined : timerText(now - timerStart));
  }, [place, timerStart, now]);

  useEffect(() => {
    if (place !== "timesheet") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
      // Keys typed into a field, or with a form open, belong there.
      const target = event.target as Element | null;
      if (target?.closest?.("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open]")) return;
      const to = keyStep(event.key, view, date, new Date());
      if (!to) return;
      event.preventDefault();
      go(to);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [place, view, date]);

  function go(to: Date, next: View = view) {
    const day = dateText(show(to, next).getTime());
    // The address still named the day it was opened on, so a link back to that day would have done nothing.
    if (item) history.replaceState(history.state, "", `#timesheet/${day}`);
  }

  function show(to: Date, next: View): Date {
    // There is nothing to see after today, apart from the rest of this week.
    const lastDay = weekOf(new Date(), firstDay)[6]!.start;
    const day = to.getTime() > lastDay ? new Date() : to;
    const text = dateText(day.getTime());
    // Today is not written down, or a tab opened again tomorrow would show yesterday.
    const sheet: Sheet = { view: next, day: text === dateText(Date.now()) ? "" : text };
    history.replaceState({ ...history.state, sheet }, "");
    setDate(day);
    setView(next);
    setSelected(new Set());
    setProblem("");
    return day;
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
      setSplitting(undefined);
    } catch (error) {
      failure = error;
    }
    await reload();
    if (failure && (editing || splitting) && !(failure instanceof SignedOutError)) setFormProblem(messageOf(failure));
    else if (failure) fail(failure);
    setBusy(false);
  }

  const review = loaded?.week;
  const items = review ? itemsOf(review) : [];
  const scope = view === "day" ? day : week;
  const inScope = overlapping(items, scope);
  const reviews = review ? loaded!.reviews : [];
  const reviewOf = (item: Item) => reviewOver(item, reviews);
  // Time on a project whose week was submitted has to wait until it comes back.
  const drafts = inScope.filter((item) => isWaiting(item) && isMine(item) && !reviewOf(item));
  const mine = items.filter((item) => isMine(item) && item.status !== "deleted");
  const live = review ? liveItems(review, now).filter(isMine) : [];
  const agentTime = total(
    items.filter((item) => !isMine(item)),
    week,
  );
  const dayItems = overlapping(items, day);
  const picked = dayItems.filter((item) => item.status !== "deleted" && selected.has(item.id));
  const plan = planMerge(picked, items);
  // The next selection starts with every choice again.
  useEffect(() => {
    if (picked.length === 0) setMerging(false);
  }, [picked.length]);

  const recentMine = loaded ? [...itemsOf(loaded.recent), ...liveItems(loaded.recent, now)].filter(isMine) : [];
  const sums: [string, Range][] = [
    ["Today", today],
    ["Yesterday", dayRange(shiftDay(new Date(now), -1))],
    ["This week", { start: weekOf(new Date(now), firstDay)[0]!.start, end: today.end }],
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
  // Repos of a project have full names too, even before any time is recorded there. Only those shown shorter need one.
  const repos = (loaded?.catalog.projects ?? []).flatMap((project) => project.repos.filter((repo) => shortKey(repo) !== repo));
  const names = [...new Set([...known, ...repos])];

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

  const correct = (correction: Correction, message: Message) =>
    change(async () => {
      await api.mark(correctionMark(correction));
      return message;
    });
  const removeNoted = (noted: Note | Commit) =>
    correct({ kind: "remove", target: noted.id }, { text: "Deleted", correction: { kind: "restore", target: noted.id } });
  const saveNote = async (note: Note, text: string) => {
    await api.mark(correctionMark({ kind: "edit", target: note.id, text }));
    setNoteEditing(undefined);
    setMessage({ text: "Note changed", correction: { kind: "edit", target: note.id, text: note.text } });
    await reload();
  };

  const takeBack = (changes: Change[]) =>
    change(async () => {
      for (const { remove, restore } of [...changes].reverse().map(undoOf)) {
        for (const id of remove) await api.undo(id);
        for (const entry of restore) await api.save(entry);
      }
      return { text: "Undone" };
    });

  /** Only ever on the person's word, since a calendar does not prove that they were there. */
  const countMeeting = (meeting: Range) => {
    const workType = loaded?.catalog.workTypes.find(({ name, archived }) => !archived && /^meetings?$/i.test(name.trim()));
    return fillGap(meeting, { context: { key: "Meeting" }, ...(workType && { workTypeId: workType.id }) });
  };
  const fillGap = (gap: Range, like: Pick<Item, "context"> & Links) =>
    change(async () => {
      // The Review page also has gaps of other weeks.
      const around = itemsOf(await api.review(gap.start, gap.end));
      const plan = planSave(undefined, { context: like.context, links: linksOf(like), ...gap }, around, {
        now: Date.now(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        newId,
      });
      if (!("change" in plan)) throw new Error(problemOf(plan));
      await api.save(plan.change.saved, plan.replaces);
      return { text: `Counted ${formatDuration(gap.end - gap.start)} as ${shortKey(like.context.key)}`, changes: [plan.change] };
    });

  const merge = (plan: MergePlan, context: WorkContext, text: string) => {
    const { entry, replaces } = mergedEntry(plan, context, newId);
    void change(async () => {
      await api.save(entry, replaces);
      const before = plan.covered.filter((item): item is TimeEntry => item.status !== "draft");
      return { text, changes: [{ saved: entry, before }] };
    });
  };

  const split = (item: Item, at: number, second: Parameters<typeof splitItem>[2]) => {
    setFormProblem("");
    return change(async () => {
      const [first, rest] = splitItem(item, at, second, newId);
      const changes: Change[] = [{ saved: first, before: item.status === "draft" ? [] : [item] }];
      // The first part goes first, to make room for the second.
      await api.save(first);
      try {
        await api.save(rest);
      } catch (error) {
        setMessage({ text: "Only the first part was saved", changes });
        // What the form was about has changed now.
        setSplitting(undefined);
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
      return { text: "Timer stopped. Its time is in your timesheet." };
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
          for (const part of plan.cut) await api.save(part);
          const took =
            plan.covered >= MINUTE ? `. It covers ${formatDuration(plan.covered)} that was recorded then` : "";
          setMessage({ text: (editing?.item ? "Saved" : "Time added") + took, changes: [plan.change, ...plan.cut.map((saved) => ({ saved, before: [] }))] });
          setEditing(undefined);
          await reload();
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

  /** On the simple screen it is always about today, whichever day the timesheet was left on. */
  const addToday = () => {
    const minute = Math.floor(Date.now() / MINUTE) * MINUTE;
    edit({ start: Math.max(dayRange(new Date()).start, minute - HOUR), end: minute });
  };

  const shownDays = look.workWeek ? workDays(days, [...items, ...live], view === "day" ? day.start : undefined) : days;
  const weekProps = { days: shownDays, items: mine, live, tones, now, onOpenDay: (to: Range) => go(new Date(to.start), "day") };

  const alert = problem && (
    <p className="problem" role="alert">
      {problem} <button onClick={() => void reload()}>Reload</button>
    </p>
  );

  const refresh = async () => void (await reload());
  const shared: Shared = {
    api,
    me,
    now,
    firstDay,
    catalog: loaded?.catalog ?? NOTHING,
    known: names,
    stamp: loaded,
    refresh,
    onFail: fail,
    tell,
    startTimer,
  };
  const pages = {
    review: <ReviewPage key={item} item={item} busy={busy} onFill={fillGap} onMeeting={countMeeting} onAdd={edit} />,
    reports: <ReportsPage key={item} week={item} />,
    dashboards: <DashboardsPage key={item} item={item} />,
    forecast: <ForecastPage />,
    clients: <ClientsPage key={item} item={item} />,
    projects: <ProjectsPage key={item} item={item} />,
    tasks: <TasksPage item={item} />,
    audit: <AuditPage key={item} item={item} />,
  };

  const page = (
    <div className={onSimple ? "phone" : look.collapsed ? "app collapsed" : "app"}>
      {onSimple ? (
        <PhoneScreen
          running={loaded?.running}
          items={recentMine.filter((item) => item.status !== "deleted")}
          today={today}
          busy={busy}
          loaded={loaded !== undefined}
          alert={alert}
          account={<AccountMenu me={me} place={place} onSignOut={signOut} />}
          onStop={stopTimer}
          onAdd={addToday}
          onEdit={(item) => edit({ item })}
          onFull={() => setSimple(false)}
        />
      ) : (
      <>
      <Sidebar
        place={place}
        look={look}
        permissions={me.permissions}
        onSearch={() => setSwitching(true)}
        onCollapse={(collapsed) => onLook({ collapsed })}
        timer={
          <TimerPanel
            running={loaded?.running}
            last={loaded?.last}
            now={now}
            known={names}
            busy={busy || !loaded}
            onStart={startTimer}
            onStop={stopTimer}
            onAdd={addTime}
          />
        }>
        <AccountMenu me={me} place={place} onSignOut={signOut} onSimple={onPhone ? () => setSimple(true) : undefined} />
      </Sidebar>

      <main>
        {place !== "timesheet" && alert}
        {place in pages && (loaded ? pages[place as keyof typeof pages] : !problem && <Loading />)}
        {place === "devices" && <DevicesPage api={api} now={now} release={me.release} onFail={fail} />}
        {place === "team" && <TeamPage key={item} item={item} />}
        {place === "settings" && <SettingsPage look={look} section={item} onChange={onLook} onMe={props.onMe} />}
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
                  <button onClick={() => go(shiftDay(date, -7))} aria-label="Previous week" title={view === "day" ? "Previous week" : "Previous week (←)"}>
                    ←
                  </button>
                  <button
                    title="Go to a date"
                    onClick={() => {
                      try {
                        datePicker.current?.showPicker();
                      } catch {
                        // An older browser has no picker to open, and the arrows still work.
                      }
                    }}
                  >
                    {isThisWeek && <strong>This week</strong>} {weekText(askedDays)}
                  </button>
                  <input
                    ref={datePicker}
                    type="date"
                    tabIndex={-1}
                    aria-hidden="true"
                    value={dateText(date.getTime())}
                    max={dateText(now)}
                    onChange={(event) => {
                      // A year typed by hand passes through 0002 and 0020 on its way.
                      const to = event.target.value ? dayOf(event.target.value) : undefined;
                      if (to && to.getFullYear() >= 2000) go(to);
                    }}
                  />
                  <button onClick={() => go(shiftDay(date, 7))} disabled={isThisWeek} aria-label="Next week" title={view === "day" ? "Next week" : "Next week (→)"}>
                    →
                  </button>
                </div>
                {!isThisWeek && (
                  <button className="link" onClick={() => go(new Date())} title="Back to this week (T)">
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
            {!review && !problem && <Loading />}
            <div className={stale ? "stale" : undefined} inert={stale} aria-busy={stale}>
            <UpdateNotice />
            <QuietNotice />
            <LastWeek />
            {review && review.rejected > 0 && <ClockNotice review={review} />}
            {drafts.length > 0 && (
              <div className="to-review">
                <span>
                  <strong>{drafts.length}</strong> to accept, {formatDuration(total(drafts, scope))} in all.
                  {view === "calendar" && <Hint about="time to accept">It has a dashed outline until you accept it.</Hint>}
                </span>
                <button className="primary" disabled={busy} onClick={() => acceptAll(drafts)}>
                  Accept all
                </button>
              </div>
            )}

            {review && <ReviewBars shown={week} items={items} reviews={reviews} />}
            {review && <GapsLine items={items} days={days} />}
            {review && loaded && overlapping(items, week).length === 0 && recentMine.length === 0 && !loaded.running && (
              <p className="notice">
                No time here yet. Start a timer, add time by hand, or <a href="#devices">connect a device</a> so your
                work is recorded as you go.
              </p>
            )}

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
                  stops={review.stops ?? []}
                  running={review.running.filter((timer) => timer.start < day.end && now > day.start)}
                  selected={selected}
                  marked={marked}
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
                  onJoin={(before, after) => {
                    const joined = planMerge([before, after], items);
                    if (joined) merge(joined, after.context, "Joined");
                  }}
                  onFill={fillGap}
                  onMeeting={countMeeting}
                  onAdd={(gap) => edit(gap)}
                  onDecide={decideOn}
                  onAcceptAll={acceptAll}
                  onUndo={undoEntry}
                  onErase={eraseEntry}
                  onStart={startTimer}
                  onStop={stopTimer}
                  onEditNote={(note) => {
                    setMessage(undefined);
                    setNoteEditing(note);
                  }}
                  onRemoveNoted={removeNoted}
                />
              </>
            )}

            {review && view !== "day" && agentTime > 0 && (
              <p className="muted footnote">
                Agents worked {formatDuration(agentTime)}, not part of your time. Open a day to see it.
              </p>
            )}
            </div>
          </>
        )}
      </main>
      </>
      )}

      <div className="message" role="status">
        {message && (
          <p>
            {message.text}
            {message.changes && (
              <button disabled={busy} onClick={() => takeBack(message.changes!)}>
                Undo
              </button>
            )}
            {message.undo && (
              <button
                disabled={busy}
                onClick={() =>
                  change(async () => {
                    await message.undo!();
                    return { text: "Undone" };
                  })
                }
              >
                Undo
              </button>
            )}
            {message.correction && (
              <button disabled={busy} onClick={() => correct(message.correction!, { text: "Undone" })}>
                Undo
              </button>
            )}
          </p>
        )}
      </div>

      <Reminders api={api} />
      <Switcher open={switching} onOpen={setSwitching} running={loaded?.running} items={recentMine.filter((item) => item.status !== "deleted")} onAdd={addTime} onStop={stopTimer} onStart={startTimer} />

      {editing && (
        <TimeForm
          editing={editing}
          known={names}
          busy={busy}
          problem={formProblem}
          fixed={editing.item?.status === "accepted" && reviewOf(editing.item) !== undefined}
          onSave={saveTime}
          onDelete={() => editing.item && void decideOn(editing.item, "deleted")}
          onClose={() => setEditing(undefined)}
        />
      )}

      {noteEditing && (
        <NoteForm key={noteEditing.id} note={noteEditing} onSave={saveNote} onFail={fail} onClose={() => setNoteEditing(undefined)} />
      )}

      {splitting && (
        <SplitForm
          item={splitting}
          known={names}
          busy={busy}
          problem={formProblem}
          onSplit={(at, second) => void split(splitting, at, second)}
          onClose={() => setSplitting(undefined)}
        />
      )}

      {picked.length > 0 && view === "day" && place === "timesheet" && !merging && (
        <BulkBar items={picked} onDone={() => setSelected(new Set())} {...(picked.length > 1 && { onMerge: () => setMerging(true) })} />
      )}
      {picked.length > 0 && view === "day" && place === "timesheet" && merging && (
        <MergeBar
          key={picked.map((item) => item.id).join()}
          count={picked.length}
          plan={plan}
          busy={busy}
          onCancel={() => setMerging(false)}
          onMerge={(context) => {
            setMerging(false);
            if (plan) merge(plan, context, "Merged");
          }}
        />
      )}
      <datalist id="labels">
        {names.map((key) => (
          <option key={key} value={shortKey(key)} />
        ))}
      </datalist>
    </div>
  );
  return <SharedProvider value={shared}>{page}</SharedProvider>;
}

function NoteForm(props: { note: Note; onSave: (note: Note, text: string) => Promise<void>; onFail: (error: unknown) => void; onClose: () => void }) {
  const { note, onSave, onFail, onClose } = props;
  const { busy, problem, run } = useAction(onFail);
  return (
    <Dialog title="Edit note" onClose={onClose}>
      <form
        onSubmit={(event) => {
          const text = fieldsOf(event)("text").trim();
          void run(async () => {
            if (!text) throw new Error("Write something, or delete the note instead.");
            if (text === note.text) onClose();
            else await onSave(note, text);
          });
        }}
      >
        <label>
          Note
          <input name="text" defaultValue={note.text} maxLength={2000} autoComplete="off" required autoFocus />
        </label>
        <Problem text={problem} />
        <button className="primary" disabled={busy}>
          Save
        </button>
      </form>
    </Dialog>
  );
}

const CLOCK_KEY = "kavri.clockNotice";

/** Records a device sent with its clock ahead. One line, until the person asks for more or has seen enough. */
function ClockNotice({ review }: { review: Review }) {
  // New ones bring it back after it was dismissed.
  const sign = `${review.rejected}:${(review.setAside ?? []).map(({ device, end }) => `${device}-${end}`).join()}`;
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(CLOCK_KEY));
  const [open, setOpen] = useState(false);
  if (dismissed === sign) return null;
  return (
    <div className="notice">
      <div className="notice-line">
        <span>
          {review.rejected} {review.rejected === 1 ? "record is" : "records are"} not counted, because a device's clock
          was ahead.
        </span>
        <span className="group">
          <button className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide" : "Show"}
          </button>
          <button
            className="link"
            onClick={() => {
              localStorage.setItem(CLOCK_KEY, sign);
              setDismissed(sign);
            }}
          >
            Dismiss
          </button>
        </span>
      </div>
      {open && (
        <>
          <p>Check the clock on that device, then add the time by hand.</p>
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
        </>
      )}
    </div>
  );
}
