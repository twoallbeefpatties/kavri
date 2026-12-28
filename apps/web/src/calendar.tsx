import { formatDuration, isLong, isRecorded, isWaiting, shortKey, total, type Item, type Range } from "@kavri/core";
import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { DrillRow } from "./drill.js";
import { clock, hourLabel, shortDay, timesOf } from "./format.js";
import { useShared } from "./shared.js";
import { listedOf, partsOf } from "./report.js";
import { find } from "./work.js";
import { blocksOf, gridOf, hoursShown, isWeekend, overlapping, type Block } from "./week.js";

const HOUR_PX = 56;
const MINUTE = 60_000;
/** Shorter blocks have no room for words. */
const ROOM_FOR_NAME = 18;
const ROOM_FOR_BRANCH = 38;

interface WeekProps {
  days: readonly Range[];
  items: readonly Item[];
  live: readonly Item[];
  tones: ReadonlyMap<string, number>;
  now: number;
  onOpenDay: (day: Range) => void;
}

const isToday = (day: Range, now: number) => now >= day.start && now < day.end;

function DayHead({ day, items, now, onOpen }: { day: Range; items: readonly Item[]; now: number; onOpen: () => void }) {
  return (
    <button className="day-head" onClick={onOpen} aria-current={isToday(day, now) ? "date" : undefined}>
      <span>{shortDay(day.start)}</span> <span className="muted">{formatDuration(total(items, day))}</span>
    </button>
  );
}

export function Calendar(
  props: WeekProps & { onEdit: (item: Item) => void; onAdd: (start: number, end: number) => void },
) {
  const { days, items, live, now } = props;
  const counted = [...items, ...live];
  const columns = days.map((day) => blocksOf(counted, day));
  const { from, to } = hoursShown(columns.flat());
  const top = (hour: number) => (hour - from) * HOUR_PX;
  const height = top(to);

  // Late nights make the day longer, but the page still opens on the working day.
  const box = useRef<HTMLDivElement>(null);
  const opensAt = top(Math.min(8, ...columns.flat().map((block) => Math.floor(block.from)).filter((hour) => hour >= 5)));
  const weekStart = days[0]!.start;
  useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = Math.max(0, opensAt - 12);
    // Only when the week changes. New time must not move the page under someone.
  }, [weekStart]);

  return (
    <div className="scroll tall" ref={box}>
      <div className="calendar" style={{ "--days": days.length } as CSSProperties}>
        <div className="corner" />
        {days.map((day) => (
          <DayHead key={day.start} day={day} items={counted} now={now} onOpen={() => props.onOpenDay(day)} />
        ))}
        <div className="hours" style={{ height }} aria-hidden="true">
          {Array.from({ length: to - from }, (_, index) => (
            <span key={index} style={{ top: top(from + index) }}>
              {hourLabel.format(new Date(2026, 0, 5, from + index))}
            </span>
          ))}
        </div>
        {days.map((day, index) => {
          const blocks = columns[index]!;
          const today = isToday(day, now);
          const last = blocks.reduce<Block | undefined>((late, block) => (late && late.to >= block.to ? late : block), undefined);
          const lastEnd = last?.item.end ?? new Date(day.start).setHours(9);
          const nowTop = top(new Date(now).getHours() + new Date(now).getMinutes() / 60);
          const start = Math.ceil(lastEnd / MINUTE) * MINUTE;
          const end = Math.min(start + 30 * MINUTE, Math.floor(now / MINUTE) * MINUTE);
          const addTop = Math.max(top(last?.to ?? 9) + 3, today ? nowTop + 5 : 0);
          const canAdd = end > start && end <= day.end && addTop + 28 <= height && !(today && live.length > 0);
          return (
            <div key={day.start} className={isWeekend(day) ? "column weekend" : "column"} style={{ height }}>
              {blocks.map((block) => (
                <CalendarBlock
                  key={block.item.id}
                  block={block}
                  live={live.includes(block.item)}
                  tone={props.tones.get(block.item.context.key) ?? 0}
                  top={top(block.from)}
                  height={Math.max(4, (block.to - block.from) * HOUR_PX - 1)}
                  onOpen={() => props.onEdit(block.item)}
                />
              ))}
              {canAdd && (
                <button
                  className="add"
                  style={{ top: addTop }}
                  onClick={() => props.onAdd(start, end)}
                  aria-label={`Add time on ${shortDay(day.start)}`}
                >
                  + Add time
                </button>
              )}
              {today && nowTop >= 0 && nowTop <= height && <div className="now" style={{ top: nowTop }} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CalendarBlock(props: { block: Block; live: boolean; tone: number; top: number; height: number; onOpen: () => void }) {
  const { item } = props.block;
  const { catalog } = useShared();
  const task = find(catalog.tasks, item.taskId);
  const second = task ? `${task.key} ${task.name}` : item.context.branch;
  const { live, height } = props;
  const length = formatDuration(item.end - item.start);
  const state = live ? "running" : isWaiting(item) ? "to accept" : isRecorded(item) ? "recorded" : "accepted";
  const project = find(catalog.projects, item.projectId);
  const text = `${shortKey(item.context.key)}${item.context.branch ? `, ${item.context.branch}` : ""}${
    task ? `, ${isWaiting(item) ? "probably " : ""}${task.key} ${task.name}` : ""
  }${project ? `, ${project.name}` : ""}, ${
    live ? `since ${clock.format(item.start)}` : timesOf(item)
  }, ${length}, ${state}${isLong(item) ? ". Long: check this" : ""}`;
  const inside = height >= ROOM_FOR_NAME && (
    <>
      <span className="first">
        <span className="name">{shortKey(item.context.key).split("/").at(-1)}</span>
        <span>{length}</span>
      </span>
      {height >= ROOM_FOR_BRANCH && <span className="name">{live ? "Running" : second}</span>}
      {isLong(item) && <span className="long">Long</span>}
    </>
  );
  const shared = {
    className: `block tone-${props.tone} ${live ? "live" : isWaiting(item) ? "draft" : "accepted"}`,
    style: { top: props.top, height },
    title: text,
  };
  // A running timer can only be changed once it stops.
  if (live) return <div {...shared}>{inside}</div>;
  return (
    <button {...shared} aria-label={text} onClick={props.onOpen}>
      {inside}
    </button>
  );
}

/** Each row opens the entries behind it, and each time opens its day. */
export function WeekTable({ days, items, live, tones, now, onOpenDay }: WeekProps) {
  const counted = [...items, ...live];
  const rows = gridOf(counted, days);
  const sum = days.reduce((time, day) => time + total(counted, day), 0);
  const parts = partsOf(counted, { start: days[0]!.start, end: days.at(-1)!.end });
  const timeOn = (day: Range, time: number, name: string) => (
    <td key={day.start} className={time ? "" : "muted"}>
      {time ? (
        <button className="day-time" onClick={() => onOpenDay(day)} aria-label={`${formatDuration(time)} on ${shortDay(day.start)}, ${name}`}>
          {formatDuration(time)}
        </button>
      ) : (
        "–"
      )}
    </td>
  );
  return (
    <div className="scroll framed">
      <table>
        <thead>
          <tr>
            <th scope="col">Repo or label</th>
            {days.map((day) => (
              <th key={day.start} scope="col">
                <button
                  className="quiet"
                  onClick={() => onOpenDay(day)}
                  aria-current={isToday(day, now) ? "date" : undefined}
                >
                  {shortDay(day.start)}
                </button>
              </th>
            ))}
            <th scope="col">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <DrillRow
              key={row.key}
              id={`week ${row.key}`}
              name={shortKey(row.key)}
              title={
                <>
                  <span className={`dot tone-${tones.get(row.key) ?? 0}`} />
                  {shortKey(row.key)}
                </>
              }
              entries={listedOf(parts.filter(({ item }) => item.context.key === row.key))}
              columns={days.length + 2}
            >
              {row.days.map((time, index) => timeOn(days[index]!, time, shortKey(row.key)))}
              <td>
                <strong>{formatDuration(row.total)}</strong>
              </td>
            </DrillRow>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            {days.map((day) => timeOn(day, total(counted, day), "all"))}
            <td>{formatDuration(sum)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function DayStrip(props: WeekProps & { selected: number }) {
  const counted = [...props.items, ...props.live];
  /** The colors of what was worked on, the same as in the list below. */
  const tonesOn = (day: Range) => [
    ...new Set(
      overlapping(counted, day)
        .filter((item) => item.status !== "deleted")
        .map((item) => props.tones.get(item.context.key) ?? 0),
    ),
  ];
  const sum = props.days.reduce((time, day) => time + total(counted, day), 0);
  return (
    <div className="strip">
      <div className="days" style={{ "--days": props.days.length } as CSSProperties}>
        {props.days.map((day) => (
          <button
            key={day.start}
            aria-pressed={day.start === props.selected}
            aria-current={isToday(day, props.now) ? "date" : undefined}
            onClick={() => props.onOpenDay(day)}
          >
            <span>{shortDay(day.start)}</span>
            <span className="muted">{formatDuration(total(counted, day))}</span>
            <span className="dots" aria-hidden="true">
              {tonesOn(day).map((tone) => (
                <span key={tone} className={`dot tone-${tone}`} />
              ))}
            </span>
          </button>
        ))}
      </div>
      <div className="week-total">
        <strong>Week total</strong>
        <span>{formatDuration(sum)}</span>
      </div>
    </div>
  );
}
