import {
  formatDuration,
  shortKey,
  total,
  type Item,
  type Note,
  type Range,
  type TimeEntry,
  type Timer,
  type WorkContext,
} from "@tymora/core";
import { linesOf, type Line } from "./day.js";
import { clock, dateAndClock, timesOf } from "./format.js";
import { Elapsed, PlayIcon, StopIcon } from "./timer.js";

export interface DayListProps {
  day: Range;
  /** Everything on this day, deleted time included. */
  items: readonly Item[];
  live: readonly Item[];
  tones: ReadonlyMap<string, number>;
  notes: readonly Note[];
  running: readonly Timer[];
  selected: ReadonlySet<string>;
  busy: boolean;
  onSelect: (id: string, on: boolean) => void;
  onEdit: (item: Item) => void;
  onDecide: (item: Item, status: TimeEntry["status"]) => void;
  onAcceptAll: (drafts: readonly Item[]) => void;
  onUndo: (entry: TimeEntry) => void;
  onStart: (context: WorkContext) => void;
  onStop: () => void;
}

export function DayList(props: DayListProps) {
  const { day, items, live, notes, running } = props;
  const kept = items.filter((item) => item.status !== "deleted");
  const deleted = items.filter((item) => item.status === "deleted");
  const mine = kept.filter((item) => item.actor.type === "person");
  const agents = kept.filter((item) => item.actor.type === "agent");
  const agentDrafts = agents.filter((item) => item.status === "draft");
  const myNotes = notes.filter((note) => note.actor.type === "person");
  const agentNotes = notes.filter((note) => note.actor.type === "agent");
  const timer = running.find((item) => item.actor.type === "person" && live.length > 0);

  const row = (item: Item) => <Row key={item.id} item={item} {...props} />;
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
    <>
      {timer && (
        <div className="now-running">
          <div>
            <strong>{shortKey(timer.context.key)}</strong> {timer.context.branch}
            <div className="muted">
              Running since {(timer.start < day.start ? dateAndClock : clock).format(timer.start)}. You can review it once
              it stops.
            </div>
          </div>
          <Elapsed since={timer.start} />
          <button className="primary" disabled={props.busy} onClick={props.onStop}>
            <StopIcon /> Stop
          </button>
        </div>
      )}

      {mine.length + myNotes.length > 0 && (
        <ol className="items" aria-label="Your time">
          {linesOf(mine, myNotes).map(line)}
        </ol>
      )}
      {mine.length + myNotes.length + live.length === 0 && <p className="empty">You have no time on this day.</p>}
      {mine.length + live.length > 0 && (
        <p className="day-total">
          Day total <strong>{formatDuration(total([...mine, ...live], day))}</strong>
        </p>
      )}

      {(agents.length > 0 || agentNotes.length > 0 || running.some((item) => item.actor.type === "agent")) && (
        <section>
          <div className="section-head">
            <h2>
              Agents <span className="muted">{formatDuration(total(agents, day))}, not part of your time</span>
            </h2>
            {agentDrafts.length > 0 && (
              <button disabled={props.busy} onClick={() => props.onAcceptAll(agentDrafts)}>
                Accept all {agentDrafts.length}
              </button>
            )}
          </div>
          {running.map(
            (item) =>
              item.actor.type === "agent" && (
                <p key={item.id} className="notice">
                  <strong>{item.actor.id}</strong> has a timer running for {shortKey(item.context.key)} since{" "}
                  {(item.start < day.start ? dateAndClock : clock).format(item.start)}.
                </p>
              ),
          )}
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
    </>
  );
}

function Row({ item, day, tones, busy, selected, ...on }: DayListProps & { item: Item }) {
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
          checked={selected.has(item.id)}
          disabled={busy}
          onChange={(event) => on.onSelect(item.id, event.target.checked)}
          aria-label={`Select ${name}`}
        />
      )}
      <span className="label">
        <span className="key">
          <span className={`dot tone-${tones.get(item.context.key) ?? 0}`} />
          {shortKey(item.context.key)}
        </span>
        <span className="part">
          {times}
          {item.context.branch && `, ${item.context.branch}`}
          {item.actor.type === "agent" && `, by ${item.actor.id}`}
          {item.status === "draft" && item.source === "timer" && ", from a timer"}
          {crossesMidnight && `. Crosses midnight, ${formatDuration(inDay)} on this day`}
        </span>
      </span>
      <span className="duration">{formatDuration(item.end - item.start)}</span>
      <span className="actions">
        {item.status === "deleted" ? (
          <button disabled={busy} onClick={() => on.onUndo(item)} aria-label={`Undo ${name}`}>
            Undo
          </button>
        ) : (
          <>
            {item.actor.type === "person" && (
              <button
                className="icon"
                disabled={busy}
                onClick={() => on.onStart(item.context)}
                aria-label={`Start a timer for ${shortKey(item.context.key)}`}
                title="Start a timer for this"
              >
                <PlayIcon />
              </button>
            )}
            <button disabled={busy} onClick={() => on.onEdit(item)} aria-label={`Edit ${name}`}>
              Edit
            </button>
            {item.status === "draft" ? (
              <>
                <button disabled={busy} onClick={() => on.onDecide(item, "deleted")} aria-label={`Delete ${name}`}>
                  Delete
                </button>
                <button disabled={busy} onClick={() => on.onDecide(item, "accepted")} aria-label={`Accept ${name}`}>
                  Accept
                </button>
              </>
            ) : (
              <>
                <button disabled={busy} onClick={() => on.onUndo(item)} aria-label={`Undo ${name}`}>
                  Undo
                </button>
                <span className="done">✓ Accepted</span>
              </>
            )}
          </>
        )}
      </span>
    </li>
  );
}
