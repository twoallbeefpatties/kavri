import { dayRange, formatDuration, isWaiting, shortKey, type Item } from "@kavri/core";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { nextClock, shiftDay, type TimeFields } from "./day.js";
import { dateText } from "./format.js";
import { LinkText, useLinkFields } from "./links.js";
import { keyFrom } from "./week.js";
import { linksOf } from "./work.js";

const two = (value: number) => String(value).padStart(2, "0");
const timeField = (at: number) => `${two(new Date(at).getHours())}:${two(new Date(at).getMinutes())}`;
const nextDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

const HALF_DAY = 12 * 3_600_000;

/** What to edit, or where to start when adding time. */
export type Editing = { item: Item } | { item?: undefined; start: number; end: number };

/** Adds time, or changes the label and times of an item. */
export function TimeForm(props: {
  editing: Editing;
  known: readonly string[];
  busy: boolean;
  problem: string;
  /** Part of time that was submitted for review. */
  fixed: boolean;
  onSave: (fields: TimeFields) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const { editing } = props;
  const busy = props.busy || props.fixed;
  const item = editing.item;
  const { links, fields } = useLinkFields(item ? linksOf(item) : {});
  const range = item ?? editing;
  const [day, setDay] = useState(dateText(range.start));
  const [from, setFrom] = useState(timeField(range.start));
  const [to, setTo] = useState(timeField(range.end));
  const [mistake, setMistake] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    dialog.current?.showModal();
    // A dialog puts the focus on its first button, which is Close.
    dialog.current?.querySelector("input")?.focus();
  }, []);

  /** Days from start to end, so time that crosses midnight keeps doing so. */
  const span = Math.round((dayRange(new Date(range.end)).start - dayRange(new Date(range.start)).start) / 86_400_000);
  const at = (days: number, time: string) => {
    const [year, month, date] = day.split("-").map(Number);
    const [hour, minute] = time.split(":").map(Number);
    return shiftTime(new Date(year!, month! - 1, date!), days, hour!, minute!);
  };
  // Fields hold whole minutes. Anything left alone keeps its exact time.
  const sameDay = day === dateText(range.start);
  const start = sameDay && from === timeField(range.start) ? range.start : at(0, from);
  const end = sameDay && to === timeField(range.end) ? range.end : endAt();
  /** Time can cross midnight, or stop doing so. An end before the start by day is more likely a mistake than a night. */
  function endAt() {
    if (span > 1 || to === timeField(range.end)) return at(span, to);
    const next = nextClock(start, to);
    return span === 1 || next - start <= HALF_DAY ? next : at(0, to);
  }
  const endsLater = Number.isFinite(end) && Number.isFinite(start) && end > start && dateText(end) !== dateText(start);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const key = keyFrom(String(data.get("key")), props.known);
    const branch = String(data.get("branch")).trim();
    if (!key) return setMistake("Use a name for this, not a web address.");
    setMistake("");
    props.onSave({ context: { key, ...(branch ? { branch } : {}) }, links: linksOf(links), start, end });
  }

  const problem = mistake || props.problem;
  return (
    <dialog ref={dialog} aria-labelledby="time-form-title" onClose={props.onClose}>
      <form onSubmit={submit}>
        <div className="title">
          <h2 id="time-form-title">{item ? "Edit time" : "Add time"}</h2>
          <button type="button" className="quiet" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </div>
        <label>
          Repo or label
          <input
            name="key"
            list="labels"
            defaultValue={item ? shortKey(item.context.key) : ""}
            maxLength={500}
            autoComplete="off"
            required
          />
        </label>
        <label>
          Branch (optional)
          <input name="branch" defaultValue={item?.context.branch} maxLength={500} autoComplete="off" />
        </label>
        {fields}
        {item && (item.projectId || item.taskId) && (
          <p className="muted">
            {isWaiting(item) ? "Suggested: " : "Linked to: "}
            <LinkText links={item} />
          </p>
        )}
        <label>
          Day
          <input type="date" value={day} onChange={(event) => setDay(event.target.value)} required />
        </label>
        <div className="pair">
          <label>
            From
            <input type="time" value={from} onChange={(event) => setFrom(event.target.value)} required />
          </label>
          <label>
            To{endsLater && ` (${nextDay.format(end)})`}
            <input type="time" value={to} onChange={(event) => setTo(event.target.value)} required />
          </label>
        </div>
        <p className="muted">
          {end > start ? formatDuration(end - start) : " "}
          {item && end > start && (start > item.start || end < item.end) && item.status !== "deleted" &&
            ". The time you cut off is deleted."}
        </p>
        {props.fixed && (
          <p className="notice">
            This was submitted for review, so it cannot change. To change it, take the week back in the Timesheet, or ask
            for it to be sent back.
          </p>
        )}
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <div className="buttons">
          <button className="primary" disabled={busy}>
            {!item ? "Add time" : isWaiting(item) ? "Save and accept" : "Save"}
          </button>
          {item && item.status !== "deleted" && (
            <button type="button" className="danger" disabled={busy} onClick={props.onDelete}>
              Delete
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}

function shiftTime(day: Date, days: number, hour: number, minute: number): number {
  const date = shiftDay(day, days);
  date.setHours(hour, minute);
  return date.getTime();
}
