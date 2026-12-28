import { formatDuration, isWaiting, shortKey, type Item, type Links, type WorkContext } from "@kavri/core";
import { useState } from "react";
import { nextClock } from "./day.js";
import { timesOf } from "./format.js";
import { useLinkFields } from "./links.js";
import { Dialog, fieldsOf, Problem } from "./ui.js";
import { keyFrom } from "./week.js";
import { linksOf } from "./work.js";

const two = (value: number) => String(value).padStart(2, "0");
const MINUTE = 60_000;

/** Cuts an item in two, and says what the second part was for. */
export function SplitForm(props: {
  item: Item;
  known: readonly string[];
  busy: boolean;
  problem: string;
  onSplit: (at: number, second: { context: WorkContext; links: Links }) => void;
  onClose: () => void;
}) {
  const { item } = props;
  const { links, fields } = useLinkFields(linksOf(item));
  const [time, setTime] = useState(() => {
    const middle = new Date(Math.round((item.start + item.end) / 2 / MINUTE) * MINUTE);
    return `${two(middle.getHours())}:${two(middle.getMinutes())}`;
  });
  const [mistake, setMistake] = useState("");
  const at = time ? nextClock(item.start, time) : NaN;
  const fits = at > item.start && at < item.end;
  const part = (start: number, end: number) => `${timesOf({ start, end })}, ${formatDuration(end - start)}`;

  return (
    <Dialog title="Split time" onClose={props.onClose}>
      <form
        onSubmit={(event) => {
          const field = fieldsOf(event);
          const key = keyFrom(field("key"), props.known);
          const branch = field("branch").trim();
          if (!key) return setMistake("Use a name for this, not a web address.");
          setMistake("");
          props.onSplit(at, { context: { key, ...(branch && { branch }) }, links: linksOf(links) });
        }}
      >
        <label>
          Split {timesOf(item)} at
          <input type="time" value={time} onChange={(event) => setTime(event.target.value)} required autoFocus />
        </label>
        <p className="muted">
          {fits ? `First part: ${shortKey(item.context.key)}, ${part(item.start, at)}` : `Choose a time between ${timesOf(item)}.`}
        </p>
        <h3>Second part{fits && `: ${part(at, item.end)}`}</h3>
        <label>
          Repo or label
          <input name="key" list="labels" defaultValue={shortKey(item.context.key)} maxLength={500} autoComplete="off" required />
        </label>
        <label>
          Branch (optional)
          <input name="branch" defaultValue={item.context.branch} maxLength={500} autoComplete="off" />
        </label>
        {fields}
        <Problem text={mistake || props.problem} />
        <div className="buttons">
          <button className="primary" disabled={props.busy || !fits}>
            {isWaiting(item) ? "Split and accept both" : "Split"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
