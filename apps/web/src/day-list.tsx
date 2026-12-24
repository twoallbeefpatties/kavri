import {
  formatDuration, gapKind,
  shortKey,
  total,
  type Commit,
  type Item,
  type Note,
  type Range,
  type TimeEntry,
  type Timer,
  type WorkContext,
} from "@kavri/core";
import { useState } from "react";
import type { ProjectReview } from "./work.js";
import { gapChoices, linesOf, type Line } from "./day.js";
import { clock, dateAndClock, timesOf } from "./format.js";
import { LinkText } from "./links.js";
import { Elapsed, PlayIcon, StopIcon } from "./timer.js";

export interface DayListProps {
  day: Range;
  /** Everything on this day, deleted time included. */
  items: readonly Item[];
  live: readonly Item[];
  tones: ReadonlyMap<string, number>;
  notes: readonly Note[];
  commits: readonly Commit[];
  /** When nobody was at the computer, and when someone was seen coming back. */
  away: readonly Range[];
  returns: readonly number[];
  running: readonly Timer[];
  selected: ReadonlySet<string>;
  /** The review that time is part of, which keeps it from changing. */
  reviewOf: (item: Item) => ProjectReview | undefined;
  busy: boolean;
  onSelect: (id: string, on: boolean) => void;
  onEdit: (item: Item) => void;
  onSplit: (item: Item) => void;
  /** Counts a gap as more of the same work as an item beside it. */
  onFill: (gap: Range, like: Item) => void;
  onAdd: (gap: Range) => void;
  onDecide: (item: Item, status: TimeEntry["status"]) => void;
  onAcceptAll: (drafts: readonly Item[]) => void;
  onUndo: (entry: TimeEntry) => void;
  /** Deletes it for good, with whatever was recorded in it. */
  onErase: (entry: TimeEntry) => void;
  onStart: (context: WorkContext, taskId?: string) => void;
  onStop: () => void;
}

export function DayList(props: DayListProps) {
  const { day, items, live, notes, commits, running } = props;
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
        <li key={`gap-${entry.id}`} className="aside gap">
          <Gap before={entry.before} after={entry.after} {...props} />
        </li>
      );
    }
    if (entry.type === "commit") {
      const { id, at, context, subject } = entry.commit;
      return (
        <li key={`commit-${id}`} className="aside note">
          <span className="times">{clock.format(at)}</span> <span className="commit">{id.slice(0, 7)}</span> {subject}
          <span className="muted"> in {shortKey(context.key)}</span>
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
              Running since {(timer.start < day.start ? dateAndClock : clock).format(timer.start)}. You can accept it once
              it stops.
            </div>
          </div>
          <Elapsed since={timer.start} />
          <button className="primary" disabled={props.busy} onClick={props.onStop}>
            <StopIcon /> Stop
          </button>
        </div>
      )}

      {mine.length + myNotes.length + commits.length > 0 && (
        <ol className="items" aria-label="Your time">
          {linesOf(mine, myNotes, commits).map(line)}
        </ol>
      )}
      {mine.length + myNotes.length + commits.length + live.length === 0 && <p className="empty">You have no time on this day.</p>}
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

function Gap({ before, after, away, returns, busy, reviewOf, onFill, onAdd }: DayListProps & { before: Item; after: Item }) {
  const gap = { start: before.end, end: after.start };
  const length = formatDuration(gap.end - gap.start);
  const kind = gapKind(gap, away, returns);
  const why = kind === "present" ? "at the computer, in other apps" : kind && (formatDuration(kind.away) === length ? "away" : `away for ${formatDuration(kind.away)}`);
  // Time in a submitted week cannot be added to.
  const choices = gapChoices(before, after).filter((item) => !reviewOf(item));
  const same = choices.length === 2 && choices[0]!.context.key === choices[1]!.context.key;
  return (
    <>
      <span>
        {length} gap{why && <span className="muted">, {why}</span>}
      </span>
      {choices.map((item) => {
        const name = shortKey(item.context.key) + (same ? `, ${item.context.branch ?? "no branch"}` : "");
        return (
          <button key={item.id} className="link" disabled={busy} onClick={() => onFill(gap, item)} aria-label={`Count the ${length} gap at ${timesOf(gap)} as ${name}`}>
            Count as {name}
          </button>
        );
      })}
      <button className="link" disabled={busy} onClick={() => onAdd(gap)} aria-label={`Count the ${length} gap at ${timesOf(gap)} as something else`}>
        Something else
      </button>
    </>
  );
}

/** Asks once more, since nothing brings it back. */
function EraseButton({ busy, name, onErase }: { busy: boolean; name: string; onErase: () => void }) {
  const [sure, setSure] = useState(false);
  return (
    <button
      className="danger"
      disabled={busy}
      onClick={() => (sure ? onErase() : setSure(true))}
      onBlur={() => setSure(false)}
      aria-label={`${sure ? "Yes, delete" : "Delete"} ${name} for good`}
    >
      {sure ? "Yes, for good" : "Delete for good"}
    </button>
  );
}

/** Shorter time than this is not worth cutting in two. */
const MIN_SPLIT_MS = 2 * 60_000;

function Row({ item, day, tones, busy, selected, reviewOf, ...on }: DayListProps & { item: Item }) {
  const times = timesOf(item);
  const name = `${shortKey(item.context.key)}, ${times}`;
  const review = reviewOf(item);
  const fixed = review && item.status === "accepted";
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
          disabled={busy || review !== undefined}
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
        {(item.projectId || item.taskId || item.workTypeId) && (
          <span className="part">
            {item.status === "draft" && "Suggested: "}
            <LinkText links={item} />
          </span>
        )}
      </span>
      <span className="duration">{formatDuration(item.end - item.start)}</span>
      <span className="actions">
        {item.status === "deleted" ? (
          <>
            <button disabled={busy} onClick={() => on.onUndo(item)} aria-label={`Undo ${name}`}>
              Undo
            </button>
            <EraseButton busy={busy} name={name} onErase={() => on.onErase(item)} />
          </>
        ) : (
          <>
            {item.actor.type === "person" && (
              <button
                className="icon"
                disabled={busy}
                onClick={() => on.onStart(item.context, item.taskId)}
                aria-label={`Start a timer for ${shortKey(item.context.key)}`}
                title="Start a timer for this"
              >
                <PlayIcon />
              </button>
            )}
            {!fixed && (
              <button disabled={busy} onClick={() => on.onEdit(item)} aria-label={`Edit ${name}`}>
                Edit
              </button>
            )}
            {!review && item.end - item.start >= MIN_SPLIT_MS && (
              <button disabled={busy} onClick={() => on.onSplit(item)} aria-label={`Split ${name}`}>
                Split
              </button>
            )}
            {item.status === "draft" ? (
              <>
                <button disabled={busy} onClick={() => on.onDecide(item, "deleted")} aria-label={`Delete ${name}`}>
                  Delete
                </button>
                {review ? (
                  <span className="done">Week submitted</span>
                ) : (
                  <button disabled={busy} onClick={() => on.onDecide(item, "accepted")} aria-label={`Accept ${name}`}>
                    Accept
                  </button>
                )}
              </>
            ) : fixed ? (
              <span className="done">✓ {review.status === "reviewed" ? "Reviewed" : "In review"}</span>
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
