import type { TimeEntry, WorkContext } from "@tymora/core";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { newId, SignedOutError, type Api, type Review } from "./api.js";
import {
  dayRange,
  decide,
  formatDuration,
  itemsOf,
  linesOf,
  mergedEntry,
  planMerge,
  SHOW_IDLE_MS,
  shiftDay,
  total,
  type Item,
  type Line,
  type MergePlan,
  type Range,
} from "./day.js";

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
/** Times only. Intl's own range format adds full dates to sessions that cross midnight. */
const timesOf = ({ start, end }: Range) => `${clock.format(start)} – ${clock.format(end)}`;
/** Saved labels keep the host. Leaving out the usual one makes them easier to scan. */
const shortKey = (key: string) => key.replace(/^github\.com\//, "");
const dateAndClock = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const longDate = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });

export function ReviewPage({ api, onSignOut }: { api: Api; onSignOut: (message?: string) => void }) {
  const [date, setDate] = useState(() => new Date());
  const [loaded, setLoaded] = useState<{ start: number; review: Review }>();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const latest = useRef(0);

  const day = dayRange(date);
  const isToday = day.start === dayRange(new Date()).start;

  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof SignedOutError) onSignOut(error.message);
      else setProblem(error instanceof Error ? error.message : "Something went wrong.");
    },
    [onSignOut],
  );

  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const review = await api.review(day.start, day.end);
      // Moving quickly between days can bring answers back out of order.
      if (request !== latest.current) return;
      setLoaded({ start: day.start, review });
      setProblem("");
    } catch (error) {
      if (request === latest.current) fail(error);
    }
  }, [api, day.start, day.end, fail]);

  useEffect(() => {
    void load();
    const refresh = () => void load();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [load]);

  function go(to: Date) {
    setDate(to);
    setSelected(new Set());
    setEditing(undefined);
    setProblem("");
  }

  /** Runs a change, then reloads so the page always shows what the server saved. */
  async function change(work: () => Promise<unknown>) {
    setBusy(true);
    let failure: unknown;
    try {
      await work();
      setSelected(new Set());
      setEditing(undefined);
    } catch (error) {
      failure = error;
    }
    await load();
    if (failure) fail(failure);
    setBusy(false);
  }

  const review = loaded?.start === day.start ? loaded.review : undefined;
  const items = review ? itemsOf(review) : [];
  const kept = items.filter((item) => item.status !== "deleted");
  const deleted = items.filter((item) => item.status === "deleted");
  const drafts = kept.filter((item) => item.status === "draft");
  const mine = kept.filter((item) => item.actor.type === "person");
  const agents = kept.filter((item) => item.actor.type === "agent");
  const myNotes = review?.notes.filter((note) => note.actor.type === "person") ?? [];
  const agentNotes = review?.notes.filter((note) => note.actor.type === "agent") ?? [];
  const decided = items.filter((item): item is TimeEntry => item.status !== "draft");
  const corrected = decided.filter((item) => item.corrected).length;
  const picked = kept.filter((item) => selected.has(item.id));
  const plan = planMerge(picked, items);
  const labels = [...new Set(kept.map((item) => item.context.key))];

  const acceptAll = () =>
    change(async () => {
      for (const draft of drafts) await api.save(decide(draft, { status: "accepted" }, newId));
    });

  const row = (item: Item) => (
    <Row
      key={item.id}
      item={item}
      day={day}
      busy={busy}
      selected={selected.has(item.id)}
      editing={editing === item.id}
      onSelect={(on) => {
        const next = new Set(selected);
        if (on) next.add(item.id);
        else next.delete(item.id);
        setSelected(next);
      }}
      onEdit={(on) => setEditing(on ? item.id : undefined)}
      onDecide={(status, context) =>
        change(() => api.save(decide(item, { status, ...(context ? { context } : {}) }, newId)))
      }
      onUndo={() => change(() => api.undo(item.id))}
    />
  );

  const line = (entry: Line) => {
    if (entry.type === "item") return row(entry.item);
    if (entry.type === "gap") {
      return (
        <li key={`gap-${entry.id}`} className="aside">
          {formatDuration(entry.length)} gap
        </li>
      );
    }
    return (
      <li key={entry.note.id} className="aside note">
        <span className="times">{clock.format(entry.note.at)}</span> {entry.note.text}
        {entry.note.actor.type === "agent" && <span className="muted"> by {entry.note.actor.id}</span>}
      </li>
    );
  };

  return (
    <main>
      <header>
        <nav aria-label="Day">
          <button onClick={() => go(shiftDay(date, -1))} aria-label="Previous day">
            ←
          </button>
          <button onClick={() => go(shiftDay(date, 1))} disabled={isToday} aria-label="Next day">
            →
          </button>
          {!isToday && <button onClick={() => go(new Date())}>Today</button>}
        </nav>
        <button className="quiet" onClick={() => onSignOut()}>
          Disconnect
        </button>
      </header>

      <div className="summary">
        <div>
          <h1>{longDate.format(date)}</h1>
          {review && (
            <p>
              <strong>{formatDuration(total(mine, day))}</strong> your time
              {decided.length > 0 && (
                <span className="muted">
                  {" "}
                  · {corrected} of {decided.length} reviewed needed a fix
                </span>
              )}
            </p>
          )}
        </div>
        {drafts.length > 0 && (
          <button className="primary" disabled={busy || editing !== undefined} onClick={acceptAll}>
            Accept all {drafts.length}
          </button>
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
      {review && kept.length + review.notes.length + review.running.length === 0 && (
        <p className="empty">No time recorded on this day.</p>
      )}

      {review?.running.map((timer) => (
        <p key={timer.id} className="notice">
          <strong>{timer.actor.type === "agent" ? `${timer.actor.id}'s timer` : "Your timer"} is running:</strong>{" "}
          {shortKey(timer.context.key)} {timer.context.branch && <span className="muted">{timer.context.branch}</span>}{" "}
          since {(timer.start < day.start ? dateAndClock : clock).format(timer.start)}. It can be reviewed once it stops.
        </p>
      ))}

      {(mine.length > 0 || myNotes.length > 0) && (
        <ol className="items" aria-label="Your time">
          {linesOf(mine, myNotes).map(line)}
        </ol>
      )}

      {(agents.length > 0 || agentNotes.length > 0) && (
        <section>
          <h2>
            Agents <span className="muted">{formatDuration(total(agents, day))}, not part of your time</span>
          </h2>
          <ol className="items" aria-label="Agent time">
            {linesOf(agents, agentNotes)
              // Agents can overlap each other, so gaps between them mean nothing.
              .filter((item) => item.type !== "gap")
              .map(line)}
          </ol>
        </section>
      )}

      {deleted.length > 0 && (
        <details>
          <summary>Deleted ({deleted.length})</summary>
          <ol className="items">{deleted.map(row)}</ol>
        </details>
      )}

      {picked.length > 0 && (
        <MergeBar
          key={picked.map((item) => item.id).join()}
          count={picked.length}
          plan={plan}
          busy={busy}
          onCancel={() => setSelected(new Set())}
          onMerge={(context) => {
            if (!plan) return;
            const { entry, replaces } = mergedEntry(plan, context, newId);
            void change(() => api.save(entry, replaces));
          }}
        />
      )}
      <datalist id="labels">
        {labels.map((label) => (
          <option key={label} value={label} />
        ))}
      </datalist>
    </main>
  );
}

interface RowProps {
  item: Item;
  day: Range;
  busy: boolean;
  selected: boolean;
  editing: boolean;
  onSelect: (on: boolean) => void;
  onEdit: (on: boolean) => void;
  onDecide: (status: TimeEntry["status"], context?: WorkContext) => void;
  onUndo: () => void;
}

function Row({ item, day, busy, selected, editing, onSelect, onEdit, onDecide, onUndo }: RowProps) {
  const times = timesOf(item);
  const name = `${shortKey(item.context.key)}, ${times}`;
  const crossesMidnight = item.start < day.start || item.end > day.end;
  const inDay = Math.min(item.end, day.end) - Math.max(item.start, day.start);
  return (
    <li className={`item ${item.status}`}>
      {item.status === "deleted" ? (
        <span />
      ) : (
        <input
          type="checkbox"
          checked={selected}
          disabled={busy}
          onChange={(event) => onSelect(event.target.checked)}
          aria-label={`Select ${name}`}
        />
      )}
      <span className="times">{times}</span>
      <span className="duration">{formatDuration(item.end - item.start)}</span>
      {editing ? (
        <LabelForm
          context={item.context}
          busy={busy}
          onCancel={() => onEdit(false)}
          onSave={(context) => onDecide("accepted", context)}
        />
      ) : (
        <>
          <span className="label">
            <span className="key">{shortKey(item.context.key)}</span>
            {item.context.branch && <span className="branch">{item.context.branch}</span>}
            {item.actor.type === "agent" && <span className="branch">by {item.actor.id}</span>}
            {item.status === "draft" && item.source === "timer" && <span className="branch">from a timer</span>}
            {crossesMidnight && <span className="part">Crosses midnight, {formatDuration(inDay)} on this day</span>}
          </span>
          <span className="actions">
            {item.status === "draft" && (
              <button disabled={busy} onClick={() => onDecide("accepted")} aria-label={`Accept ${name}`}>
                Accept
              </button>
            )}
            {item.status === "accepted" && <span className="done">✓ Accepted</span>}
            {item.status !== "deleted" && (
              <button className="quiet" disabled={busy} onClick={() => onEdit(true)} aria-label={`Relabel ${name}`}>
                Relabel
              </button>
            )}
            {item.status !== "draft" && (
              <button className="quiet" disabled={busy} onClick={onUndo} aria-label={`Undo ${name}`}>
                Undo
              </button>
            )}
            {item.status !== "deleted" && (
              <button
                className="quiet"
                disabled={busy}
                onClick={() => onDecide("deleted")}
                aria-label={`Delete ${name}`}
              >
                Delete
              </button>
            )}
          </span>
        </>
      )}
    </li>
  );
}

function LabelForm(props: {
  context: WorkContext;
  busy: boolean;
  onCancel: () => void;
  onSave: (context: WorkContext) => void;
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const key = String(data.get("key")).trim();
    const branch = String(data.get("branch")).trim();
    if (key) props.onSave({ key, ...(branch ? { branch } : {}) });
  }
  return (
    <form
      className="relabel"
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key === "Escape") props.onCancel();
      }}
    >
      <input
        name="key"
        list="labels"
        defaultValue={props.context.key}
        aria-label="Repo or label"
        maxLength={500}
        required
        autoFocus
        onFocus={(event) => event.target.select()}
      />
      <input
        name="branch"
        defaultValue={props.context.branch}
        aria-label="Branch"
        placeholder="Branch (optional)"
        maxLength={500}
      />
      <button disabled={props.busy}>Save</button>
      <button type="button" className="quiet" onClick={props.onCancel}>
        Cancel
      </button>
    </form>
  );
}

function MergeBar(props: {
  count: number;
  plan: MergePlan | undefined;
  busy: boolean;
  onCancel: () => void;
  onMerge: (context: WorkContext) => void;
}) {
  const { plan, count } = props;
  const [choice, setChoice] = useState(0);
  const also = plan ? plan.covered.length - count : 0;
  return (
    <div className="merge" role="region" aria-label="Merge">
      {plan ? (
        <>
          <p>
            <strong>{timesOf(plan.range)}</strong>,{" "}
            {formatDuration(plan.range.end - plan.range.start)}
            <span className="muted">
              {plan.idle >= SHOW_IDLE_MS && ` · adds ${formatDuration(plan.idle)} not counted now`}
              {also > 0 && ` · includes ${also} more in between`}
            </span>
          </p>
          <select aria-label="Label" value={choice} onChange={(event) => setChoice(Number(event.target.value))}>
            {plan.contexts.map((context, index) => (
              <option key={index} value={index}>
                {shortKey(context.key)}
                {context.branch ? ` (${context.branch})` : ""}
              </option>
            ))}
          </select>
          <button className="primary" disabled={props.busy} onClick={() => props.onMerge(plan.contexts[choice]!)}>
            Merge
          </button>
        </>
      ) : (
        <p>{count === 1 ? "Select another session to merge." : "Your time and agent time cannot be merged."}</p>
      )}
      <button className="quiet" onClick={props.onCancel}>
        Cancel
      </button>
    </div>
  );
}
