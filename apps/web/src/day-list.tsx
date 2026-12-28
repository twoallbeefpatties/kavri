import {
  formatDuration,
  gapKind,
  isLong,
  isRecorded,
  isWaiting,
  shortKey,
  total,
  type Commit,
  type Item,
  type Note,
  type Range,
  type Stop,
  type StopReason,
  type TimeEntry,
  type Timer,
  type WorkContext,
} from "@kavri/core";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useDismiss } from "./ui.js";
import type { ProjectReview } from "./work.js";
import { foldCommits, gapChoices, joins, linesOf, openMeetings, type Line, type OpenMeeting } from "./day.js";
import { clock, dateAndClock, timesOf } from "./format.js";
import { Chevron } from "./icons.js";
import { LinkText } from "./links.js";
import { Empty, useLoad, useShared } from "./shared.js";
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
  stops: readonly Stop[];
  running: readonly Timer[];
  selected: ReadonlySet<string>;
  /** The entry another page led to, as its ID is written in the address. */
  marked: string;
  /** The review that time is part of, which keeps it from changing. */
  reviewOf: (item: Item) => ProjectReview | undefined;
  busy: boolean;
  onSelect: (id: string, on: boolean) => void;
  onEdit: (item: Item) => void;
  onSplit: (item: Item) => void;
  /** Makes one entry of two that touch. */
  onJoin: (before: Item, after: Item) => void;
  /** Counts a gap as more of the same work as an item beside it. */
  onFill: (gap: Range, like: Item) => void;
  onAdd: (gap: Range) => void;
  onMeeting: (meeting: Range) => void;
  onDecide: (item: Item, status: TimeEntry["status"]) => void;
  onAcceptAll: (drafts: readonly Item[]) => void;
  onUndo: (entry: TimeEntry) => void;
  /** Deletes it for good, with whatever was recorded in it. */
  onErase: (entry: TimeEntry) => void;
  onStart: (context: WorkContext, taskId?: string) => void;
  onStop: () => void;
  onEditNote: (note: Note) => void;
  onRemoveNoted: (noted: Note | Commit) => void;
}

export function DayList(props: DayListProps) {
  const { day, items, live, notes, commits, running } = props;
  const kept = items.filter((item) => item.status !== "deleted");
  const deleted = items.filter((item) => item.status === "deleted");
  const mine = kept.filter((item) => item.actor.type === "person");
  const agents = kept.filter((item) => item.actor.type === "agent");
  const agentDrafts = agents.filter(isWaiting);
  const myNotes = notes.filter((note) => note.actor.type === "person");
  const agentNotes = notes.filter((note) => note.actor.type === "agent");
  const { me, now } = useShared();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const calendar = useLoad(`meetings:${me.calendar?.host}:${me.calendar?.titles}:${day.start}`, async (api) => (me.calendar ? api.meetings(day, zone) : undefined));
  const merged = useLoad(`pulls:${me.github?.login}:${day.start}`, async (api) => (me.github ? api.mergedPulls(day) : undefined));
  const pulls = merged?.pulls ?? [];
  const own = items.filter((item) => item.actor.type === "person");
  const inDay = (calendar?.meetings ?? []).filter(({ start }) => start >= day.start);
  const meetings = openMeetings(inDay, [...own, ...live], now);
  const timer = running.find((item) => item.actor.type === "person" && live.length > 0);

  const row = (item: Item) => <Row key={item.id} item={item} above={undefined} {...props} />;
  /** `after` is the repo or label of the time above, which a commit there need not repeat. */
  const line = (entry: Line, after?: string) => {
    if (entry.type === "item") return row(entry.item);
    if (entry.type === "gap") {
      return (
        <li key={`gap-${entry.id}`} className="aside gap">
          <Gap
            gap={{ start: entry.before.end, end: entry.after.start }}
            meetings={entry.meetings}
            // Time in a submitted week cannot be added to.
            choices={gapChoices(entry.before, entry.after).filter((item) => !props.reviewOf(item))}
            away={props.away}
            returns={props.returns}
            stops={props.stops}
            busy={props.busy}
            onFill={props.onFill}
            onMeeting={props.onMeeting}
            onAdd={props.onAdd}
          />
        </li>
      );
    }
    if (entry.type === "meeting") {
      const { start, end, title } = entry.meeting;
      const times = timesOf(entry.meeting);
      return (
        <li key={`meeting-${start}`} className="aside gap">
          <span className="times">{times}</span>
          <span>Meeting{title && `, ${title}`}</span>
          <button className="link" disabled={props.busy} onClick={() => props.onMeeting({ start, end })} aria-label={`Count ${times} as a meeting`}>
            Count as meeting
          </button>
          <button className="link" disabled={props.busy} onClick={() => props.onAdd({ start, end })} aria-label={`Count ${times} as something else`}>
            Something else
          </button>
        </li>
      );
    }
    if (entry.type === "pull") {
      const { issue, at, key, title, url } = entry.pull;
      return (
        <li key={`pull-${issue}`} className="aside note">
          <span className="times">{clock.format(at)}</span>
          <span className="said">
            Merged{" "}
            <a href={url} target="_blank" rel="noreferrer">
              {key === after ? issue.slice(issue.indexOf("#")) : issue}
            </a>{" "}
            {title}
          </span>
        </li>
      );
    }
    if (entry.type === "commit") {
      const { id, at, context, subject } = entry.commit;
      return (
        <li key={`commit-${id}`} className="aside note">
          <span className="times">{clock.format(at)}</span>
          <span className="said">
            <span className="commit">{id.slice(0, 7)}</span> {subject}
            {context.key !== after && <span className="muted"> in {shortKey(context.key)}</span>}
          </span>
          <MoreMenu name={subject} busy={props.busy} choices={[{ text: "Delete", danger: true, run: () => props.onRemoveNoted(entry.commit) }]} />
        </li>
      );
    }
    return (
      <li key={entry.note.id} className="aside note">
        <span className="times">{clock.format(entry.note.at)}</span>
        <span className="said">
          {entry.note.text}
          {entry.note.actor.type === "agent" && <span className="muted"> by {entry.note.actor.id}</span>}
        </span>
        <MoreMenu
          name={`note at ${clock.format(entry.note.at)}`}
          busy={props.busy}
          choices={[
            { text: "Edit", run: () => props.onEditNote(entry.note) },
            { text: "Delete", danger: true, run: () => props.onRemoveNoted(entry.note) },
          ]}
        />
      </li>
    );
  };
  const list = (lines: Line[]) => {
    let before: Item | undefined;
    return foldCommits(lines).map((entry) => {
      if (entry.type === "commits") {
        const commits = entry.lines.map(({ commit }) => commit);
        return (
          <Commits key={`commits-${commits[0]!.id}`} commits={commits}>
            {entry.lines.map((one) => line(one, before?.context.key))}
          </Commits>
        );
      }
      if (entry.type !== "item") return line(entry, before?.context.key);
      const above = before;
      before = entry.item;
      return <Row key={entry.item.id} item={entry.item} above={above} {...props} />;
    });
  };

  return (
    <>
      {timer && (
        <div className="now-running">
          <div>
            <strong>{shortKey(timer.context.key)}</strong> {timer.context.branch}
            <div className="muted">
              Running since {(timer.start < day.start ? dateAndClock : clock).format(timer.start)}. It is saved once it
              stops.
            </div>
          </div>
          <Elapsed since={timer.start} />
          <button className="primary" disabled={props.busy} onClick={props.onStop}>
            <StopIcon /> Stop
          </button>
        </div>
      )}

      {mine.length + myNotes.length + commits.length + meetings.length + pulls.length > 0 && (
        <ol className="items" aria-label="Your time">
          {list(linesOf(mine, myNotes, commits, meetings, pulls))}
        </ol>
      )}
      {calendar?.failed && (
        <p className="muted footnote">
          Your calendar could not be read, so meetings are not shown. Check it in <a href="#settings/calendar">Settings</a>.
        </p>
      )}
      {merged?.failed && (
        <p className="muted footnote">
          GitHub could not be asked for merged pull requests. Check it in <a href="#settings/github">Settings</a>.
        </p>
      )}
      {mine.length + myNotes.length + commits.length + pulls.length + live.length === 0 && <Empty>You have no time on this day.</Empty>}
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
            {/* Agents can overlap each other, so gaps between them mean nothing. */}
            {list(linesOf(agents, agentNotes).filter((item) => item.type !== "gap"))}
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

/** Many commits in a row, behind their number. */
function Commits({ commits, children }: { commits: readonly Commit[]; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const times = timesOf({ start: commits[0]!.at, end: commits.at(-1)!.at });
  return (
    <>
      <li className="aside note">
        <span className="times">{times}</span>
        <button className="count" aria-expanded={open} aria-label={`${commits.length} commits, ${times}`} onClick={() => setOpen(!open)}>
          {commits.length} commits <Chevron />
        </button>
      </li>
      {open && children}
    </>
  );
}

const STOPPED: Record<StopReason, string> = {
  paused: "recording was paused",
  manual: "switched to timers only",
  skipped: "in a repo that is not recorded",
  closed: "VS Code was closed",
  off: "recording was turned off",
};

type GapProps = Pick<DayListProps, "away" | "returns" | "stops" | "busy" | "onFill" | "onMeeting" | "onAdd"> & {
  gap: Range;
  meetings: readonly OpenMeeting[];
  /** What it can be counted as more of. */
  choices: readonly Item[];
  /** One row in a list of gaps, rather than a line between the entries of a day. */
  listed?: boolean;
  onSkip?: () => void;
};

/** What is known about a gap, and what can be done with it. */
export function Gap({ gap, meetings, choices, listed = false, away, returns, stops, busy, onFill, onMeeting, onAdd, onSkip }: GapProps) {
  const length = formatDuration(gap.end - gap.start);
  const kind = gapKind(gap, away, returns, stops);
  const why =
    typeof kind === "string"
      ? kind === "present"
        ? "at the computer, in other apps"
        : STOPPED[kind]
      : kind && (formatDuration(kind.away) === length ? "away" : `away for ${formatDuration(kind.away)}`);
  // In a list of gaps each row lines up, so its choices can be buttons. In a day they are words in a line.
  const look = listed ? undefined : "link";
  const same = choices.length === 2 && choices[0]!.context.key === choices[1]!.context.key;
  return (
    <>
      {listed ? (
        <>
          <span className="span">
            {timesOf(gap)}
            {why && <span className="sub">{why}</span>}
          </span>
          <strong>{length}</strong>
        </>
      ) : (
        <>
          <span className="times">{length} gap</span>
          {why && <span>{why}</span>}
        </>
      )}
      <span className="choices">
        {meetings.map((meeting) => (
          <button key={meeting.start} className={look} disabled={busy} onClick={() => onMeeting({ start: meeting.start, end: meeting.end })}>
            Count {timesOf(meeting)} as meeting{meeting.title && `, ${meeting.title}`}
          </button>
        ))}
        {/* Said once here. Each button says all of it to a screen reader. */}
        <span aria-hidden="true">Count as</span>
        {choices.map((item) => {
          const name = shortKey(item.context.key) + (same ? `, ${item.context.branch ?? "no branch"}` : "");
          return (
            <button key={item.id} className={look} disabled={busy} onClick={() => onFill(gap, item)} aria-label={`Count the ${length} gap at ${timesOf(gap)} as ${name}`}>
              {name}
            </button>
          );
        })}
        <button className={look} disabled={busy} onClick={() => onAdd(gap)} aria-label={`Count the ${length} gap at ${timesOf(gap)} as something else`}>
          something else
        </button>
      </span>
      {onSkip && (
        <button className="skip" onClick={onSkip} aria-label={`The ${length} gap at ${timesOf(gap)} was not work`}>
          Not work
        </button>
      )}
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

interface Choice {
  text: string;
  danger?: boolean;
  run: () => void;
}

/** What is done to a row less often, behind one button, so a long day stays quiet. */
function MoreMenu({ name, busy, choices }: { name: string; busy: boolean; choices: Choice[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, box, close);
  if (choices.length === 0) return null;
  return (
    <span className="more" ref={box}>
      <button className="icon" aria-expanded={open} aria-label={`More for ${name}`} title="More" disabled={busy} onClick={() => setOpen(!open)}>
        ⋯
      </button>
      {open && (
        <span className="more-menu" role="group" aria-label={`More for ${name}`}>
          {choices.map(({ text, danger, run }) => (
            <button
              key={text}
              className={danger ? "danger" : undefined}
              aria-label={`${text} ${name}`}
              onClick={() => {
                setOpen(false);
                run();
              }}
            >
              {text}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

/** Shorter time than this is not worth cutting in two. */
const MIN_SPLIT_MS = 2 * 60_000;

function Row({ item, above, day, tones, stops, busy, selected, marked, reviewOf, ...on }: DayListProps & { item: Item; above: Item | undefined }) {
  const times = timesOf(item);
  const name = `${shortKey(item.context.key)}, ${times}`;
  const isMarked = encodeURIComponent(item.id) === marked;
  const box = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (isMarked) box.current?.scrollIntoView({ block: "center" });
  }, [isMarked]);
  const review = reviewOf(item);
  const fixed = review && item.status === "accepted";
  const crossesMidnight = item.start < day.start || item.end > day.end;
  const inDay = Math.min(item.end, day.end) - Math.max(item.start, day.start);
  const recorded = item.status === "draft" || item.automatic === true;
  const long = !review && isLong(item);
  const details = [item.context.branch, item.actor.type === "agent" && `by ${item.actor.id}`, item.status === "draft" && item.source === "timer" && "from a timer"]
    .filter(Boolean)
    .join(", ");
  // Two rows of the same work with no gap to show would otherwise look like a mistake.
  const cut = above && joins(above, item) && isRecorded(above) && isRecorded(item) ? gapKind({ start: above.end, end: item.start }, [], [], stops) : undefined;
  const linked = Boolean(item.projectId || item.taskId || item.workTypeId);
  const canJoin = above && !review && !reviewOf(above) && joins(above, item);
  const canSplit = !review && item.end - item.start >= MIN_SPLIT_MS;
  // What most time is only gets a check, so what differs stands out.
  const settled = item.status === "deleted" || review || isWaiting(item) ? "" : recorded ? "Recorded" : "Accepted";
  const state =
    item.status === "deleted"
      ? "Deleted"
      : recorded
        ? review && "Week submitted"
        : review && `✓ ${review.status === "reviewed" ? "Reviewed" : "In review"}`;
  return (
    <li ref={box} aria-current={isMarked || undefined} className={`item ${item.status === "draft" && !isWaiting(item) ? "accepted" : item.status}`}>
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
      {/* Times come first and line up with those of notes and commits, so a day reads from top to bottom. */}
      <span className="when">
        {times}
        {crossesMidnight && <span className="part">{formatDuration(inDay)} on this day</span>}
      </span>
      <span className="label">
        <span className="key">
          <span className={`dot tone-${tones.get(item.context.key) ?? 0}`} />
          {shortKey(item.context.key)}
        </span>
        {typeof cut === "string" && cut !== "present" && <span className="part">New row: {STOPPED[cut]}</span>}
        {(details || linked) && (
          <span className="part">
            {details}
            {details && linked && " · "}
            {linked && isWaiting(item) && "Suggested: "}
            {linked && <LinkText links={item} />}
          </span>
        )}
      </span>
      <span className="duration">
        {settled && !long && (
          <span className="settled" title={settled}>
            <span aria-hidden="true">✓</span>
            <span className="unseen">{settled} </span>
          </span>
        )}
        {formatDuration(item.end - item.start)}
        {long ? (
          <span className="long" title="Recorded without a break. Check that you were there the whole time.">
            Long: check this
          </span>
        ) : (
          state && <span className="done">{state}</span>
        )}
      </span>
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
            {long && canSplit && (
              <button disabled={busy} onClick={() => on.onSplit(item)} aria-label={`Split ${name}`}>
                Split
              </button>
            )}
            {!review && isWaiting(item) && (
              <button className="primary" disabled={busy} onClick={() => on.onDecide(item, "accepted")} aria-label={`Accept ${name}`}>
                Accept
              </button>
            )}
            <MoreMenu
              name={name}
              busy={busy}
              choices={[
                ...(canSplit && !long ? [{ text: "Split", run: () => on.onSplit(item) }] : []),
                ...(canJoin ? [{ text: "Join with the one above", run: () => on.onJoin(above, item) }] : []),
                ...(long && !isWaiting(item) ? [{ text: "Time is right", run: () => on.onDecide(item, "accepted") }] : []),
                ...(fixed
                  ? []
                  : recorded
                    ? [{ text: "Delete", danger: true, run: () => on.onDecide(item, "deleted") }]
                    : [{ text: "Undo", run: () => on.onUndo(item) }]),
              ]}
            />
          </>
        )}
      </span>
    </li>
  );
}
