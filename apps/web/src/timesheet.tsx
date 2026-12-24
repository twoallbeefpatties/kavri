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
} from "@tymora/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { newId, SignedOutError, type Api } from "./api.js";
import { Calendar, DayStrip, WeekTable } from "./calendar.js";
import { DayList } from "./day-list.js";
import { decide, mergedEntry, planMerge, planSave, shiftDay, undoOf, type Change, type TimeFields } from "./day.js";
import { longDate, timesOf, weekText } from "./format.js";
import { MergeBar } from "./merge-bar.js";
import { TimeForm, type Editing } from "./time-form.js";
import { TimerPanel, useTimerMarks } from "./timer.js";
import { liveItems, overlapping, recentRange, tonesOf, weekOf } from "./week.js";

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
}

/** Says what a change did, with the way back when there is one. */
interface Message {
  text: string;
  changes?: Change[];
}

const isMine = (item: { actor: Item["actor"] }) => item.actor.type === "person";
const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong.");

export function TimesheetPage({ api, onSignOut }: { api: Api; onSignOut: (message?: string) => void }) {
  // Seven columns do not fit a phone.
  const [view, setView] = useState<View>(() => (window.matchMedia("(max-width: 44rem)").matches ? "day" : "calendar"));
  const [date, setDate] = useState(() => new Date());
  const [now, setNow] = useState(Date.now);
  const [loaded, setLoaded] = useState<Loaded>();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<Editing>();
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

  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const [weekReview, recentReview, timer] = await Promise.all([
        api.review(week.start, week.end),
        api.review(recent.start, recent.end),
        api.timer(),
      ]);
      // Moving quickly between weeks can bring answers back out of order.
      if (request !== latest.current) return;
      setLoaded({ weekStart: week.start, week: weekReview, recent: recentReview, ...timer });
      setNow(Date.now());
      setProblem("");
    } catch (error) {
      if (request === latest.current) fail(error);
    }
  }, [api, week.start, week.end, recent.start, recent.end, fail]);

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
  const drafts = inScope.filter((item) => item.status === "draft" && isMine(item));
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
      [
        loaded?.running,
        loaded?.last,
        ...items,
        ...(loaded ? itemsOf(loaded.recent) : []),
      ].flatMap((item) => (item ? [item.context.key] : [])),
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

  const takeBack = (changes: Change[]) =>
    change(async () => {
      for (const { remove, restore } of [...changes].reverse().map(undoOf)) {
        for (const id of remove) await api.undo(id);
        for (const entry of restore) await api.save(entry);
      }
      return { text: "Undone" };
    });

  const startTimer = (context: WorkContext) =>
    change(async () => {
      await sendMark(context);
      return { text: `Timer started for ${shortKey(context.key)}` };
    });
  const stopTimer = () =>
    change(async () => {
      await sendMark();
      return { text: "Timer stopped. Its time is ready to review." };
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
          const took = plan.covered >= MINUTE ? `. It covers ${formatDuration(plan.covered)} that was recorded then` : "";
          setMessage({ text: (editing?.item ? "Saved" : "Time added") + took, changes: [plan.change] });
          setEditing(undefined);
          await load();
        } else if (plan.problem === "overlap") {
          const name = `${shortKey(plan.with.context.key)}, ${timesOf(plan.with)}`;
          setFormProblem(
            plan.with.status === "deleted"
              ? `This overlaps time you deleted: ${name}. Undo that first, in the Day view.`
              : `This overlaps ${name}.`,
          );
        } else {
          setFormProblem("That time has not happened yet.");
        }
      } else {
        setFormProblem("The end must be later than the start.");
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
    const start =
      shown.start >= today.start ? Math.max(today.start, minute - HOUR) : new Date(shown.start).setHours(9);
    edit({ start, end: shown.start >= today.start ? minute : start + HOUR });
  };

  const weekProps = { days, items: mine, live, tones, now, onOpenDay: (to: Range) => go(new Date(to.start), "day") };

  return (
    <div className="app">
      <aside>
        <p className="brand">
          <img src="/icon.svg" alt="" width="24" height="24" /> Tymora
        </p>
        <TimerPanel
          running={loaded?.running}
          last={loaded?.last}
          known={known}
          busy={busy || !loaded}
          onStart={startTimer}
          onStop={stopTimer}
        />
        <button className="quiet disconnect" onClick={() => onSignOut()}>
          Disconnect
        </button>
      </aside>

      <main>
        <div className="bar">
          <h1>Timesheet</h1>
          <div className="group">
            <div className="switch" role="group" aria-label="View">
              {(Object.keys(VIEWS) as View[]).map((name) => (
                <button key={name} aria-pressed={view === name} onClick={() => go(date, name)}>
                  {VIEWS[name]}
                </button>
              ))}
            </div>
            <button onClick={addTime}>Add time</button>
          </div>
        </div>

        <div className="bar">
          <nav aria-label="Week">
            <button className="icon" onClick={() => go(shiftDay(date, -7))} aria-label="Previous week">
              ←
            </button>
            <button className="icon" onClick={() => go(shiftDay(date, 7))} disabled={isThisWeek} aria-label="Next week">
              →
            </button>
            <strong>{weekText(days)}</strong>
            {!isThisWeek && (
              <button className="link" onClick={() => go(new Date())}>
                Back to this week
              </button>
            )}
          </nav>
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

        {problem && (
          <p className="problem" role="alert">
            {problem} <button onClick={() => void load()}>Reload</button>
          </p>
        )}
        {!review && !problem && <p className="muted">Loading…</p>}
        {review && review.rejected > 0 && (
          <p className="notice">
            {review.rejected} {review.rejected === 1 ? "record is" : "records are"} not counted, because the device's
            clock was ahead of the server's. Check the clock on that device.
          </p>
        )}
        {drafts.length > 0 && (
          <div className="to-review">
            <span>
              <strong>{drafts.length}</strong> to review, {formatDuration(total(drafts, scope))} in all.
              {view === "calendar" && " They have a dashed outline until you accept them."}
            </span>
            <button className="primary" disabled={busy} onClick={() => acceptAll(drafts)}>
              Accept all
            </button>
          </div>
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
              running={review.running.filter((timer) => timer.start < day.end && now > day.start)}
              selected={selected}
              busy={busy}
              onSelect={(id, on) => {
                const next = new Set(selected);
                if (on) next.add(id);
                else next.delete(id);
                setSelected(next);
              }}
              onEdit={(item) => edit({ item })}
              onDecide={decideOn}
              onAcceptAll={acceptAll}
              onUndo={undoEntry}
              onStart={startTimer}
              onStop={stopTimer}
            />
          </>
        )}

        {review && decided.length > 0 && (
          <p className="muted footnote">
            {corrected} of {decided.length} reviewed {view === "day" ? "on this day" : "this week"} needed a fix.
          </p>
        )}
        {review && view !== "day" && agentTime > 0 && (
          <p className="muted footnote">
            Agents worked {formatDuration(agentTime)} in this week. That is not part of your time. Open a day to review it.
          </p>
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

      {editing && (
        <TimeForm
          editing={editing}
          known={known}
          busy={busy}
          problem={formProblem}
          onSave={saveTime}
          onDelete={() => editing.item && void decideOn(editing.item, "deleted")}
          onClose={() => setEditing(undefined)}
        />
      )}

      {picked.length > 0 && view === "day" && (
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
}
