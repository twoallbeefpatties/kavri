import { formatDuration, shortKey, type TimeEntry } from "@kavri/core";
import { createContext, useContext, useId, useState, type ReactNode } from "react";
import { dateText, timesOf, weekdayDate } from "./format.js";
import { LinkText } from "./links.js";
import { listedWhole, type Listed } from "./report.js";
import { To, useRemembered, useShared } from "./shared.js";
import { Hint } from "./ui.js";
import { nameOf } from "./work.js";

/** A long period can have thousands. */
const FIRST = 50;

/** The day an entry is on in the timesheet, with that entry marked. */
export const entryPlace = ({ id, day }: { id: string; day: number }) => `timesheet/${dateText(day)}/${encodeURIComponent(id)}`;

/** Lets the entries behind a number be selected, on a page that can change them. */
export const Picking = createContext<{ selected: ReadonlySet<string>; onSelect: (selected: ReadonlySet<string>) => void } | undefined>(undefined);

/** The same selection with some more, or without them. */
export function withPicked(selected: ReadonlySet<string>, ids: readonly string[], on: boolean): ReadonlySet<string> {
  const next = new Set(selected);
  for (const id of ids) {
    if (on) next.add(id);
    else next.delete(id);
  }
  return next;
}

/** A box for a whole list, half on when only some of it is selected. */
export function PickAll({ label, ids, selected, onSelect }: { label: string; ids: readonly string[]; selected: ReadonlySet<string>; onSelect: (on: boolean) => void }) {
  const chosen = ids.filter((id) => selected.has(id)).length;
  return (
    <input
      type="checkbox"
      aria-label={label}
      disabled={ids.length === 0}
      checked={chosen > 0 && chosen === ids.length}
      ref={(box) => {
        if (box) box.indeterminate = chosen > 0 && chosen < ids.length;
      }}
      onChange={(event) => onSelect(event.target.checked)}
    />
  );
}

/**
 * A row of a table that opens to show the entries behind its numbers. `children` are the cells after the first.
 * `id` is unique on the page, so that going back finds the row open again.
 */
export function DrillRow(props: { id: string; name: string; title: ReactNode; entries: readonly Listed[]; columns: number; children: ReactNode }) {
  const { name, title, entries, columns, children } = props;
  const [open, setOpen] = useRemembered(`row ${props.id}`, false);
  const list = useId();
  const picking = useContext(Picking);
  const toggle = () => {
    // What is out of sight is never changed.
    if (open) picking?.onSelect(withPicked(picking.selected, entries.map(({ id }) => id), false));
    setOpen(!open);
  };
  if (entries.length === 0) {
    return (
      <tr>
        <th scope="row">{title}</th>
        {children}
      </tr>
    );
  }
  return (
    <>
      <tr
        className="opens"
        onClick={(event) => {
          // The button does the same for a keyboard. Links in the row keep working, and so does selecting its text.
          if ((event.target as Element).closest("a, button") || String(getSelection())) return;
          toggle();
        }}
      >
        <th scope="row">
          <span className="pick">
            <button className="chevron" aria-expanded={open} aria-controls={open ? list : undefined} aria-label={`Entries of ${name}`} onClick={toggle}>
              <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
                <path d="M7.5 5l5 5-5 5" />
              </svg>
            </button>
            <span>{title}</span>
          </span>
        </th>
        {children}
      </tr>
      {open && (
        <tr className="drill" id={list}>
          <td colSpan={columns}>
            <Entries name={name} entries={entries} />
          </td>
        </tr>
      )}
    </>
  );
}

/** How many entries were wrong, which opens to show them. */
export function Fixes({ fixed, text }: { fixed: readonly TimeEntry[]; text: string }) {
  const [open, setOpen] = useRemembered("fixes", false);
  const list = useId();
  if (fixed.length === 0) return <p className="muted footnote">{text}.</p>;
  return (
    <div className="fixes">
      <p className="muted footnote">
        <button className="link" aria-expanded={open} aria-controls={open ? list : undefined} onClick={() => setOpen(!open)}>
          {text}
        </button>{" "}
        <Hint about="fixes">Time you added by hand, deleted, or whose times, repo, or branch you changed.</Hint>
      </p>
      {open && (
        <div className="drill framed" id={list}>
          <Entries name="Needed a fix" entries={listedWhole(fixed)} />
        </div>
      )}
    </div>
  );
}

function Entries({ name, entries }: { name: string; entries: readonly Listed[] }) {
  const { catalog, me } = useShared();
  const [all, setAll] = useState(false);
  const shown = all ? entries : entries.slice(0, FIRST);
  const picking = useContext(Picking);
  const ids = [...new Set(entries.flatMap(({ id, saved }) => (saved ? [id] : [])))];
  return (
    <>
      {picking && ids.length > 1 && (
        <label className="pick-all">
          <PickAll
            label={`Select all entries of ${name}`}
            ids={ids}
            selected={picking.selected}
            onSelect={(on) => {
              // Everything that is selected has to be in sight.
              if (on) setAll(true);
              picking.onSelect(withPicked(picking.selected, ids, on));
            }}
          />
          Select all {ids.length}
        </label>
      )}
      <ul aria-label={`Entries of ${name}`}>
        {shown.map((entry) => {
          const { id, start, personId, agent, branch, toAccept, deleted } = entry;
          const when = `${weekdayDate.format(start)}, ${timesOf(entry)}`;
          const others = personId !== undefined && personId !== me.id;
          return (
            <li key={`${id}-${start}`}>
              {/* Someone else's timesheet is their own. */}
              <span className="drill-when">
                {picking && (
                  <input
                    type="checkbox"
                    aria-label={`Select ${shortKey(entry.key)}, ${when}`}
                    title={entry.saved ? undefined : "It can be changed here once it is saved"}
                    disabled={!entry.saved}
                    checked={picking.selected.has(id)}
                    onChange={(event) => picking.onSelect(withPicked(picking.selected, [id], event.target.checked))}
                  />
                )}
                <span>{others ? when : <To to={entryPlace(entry)}>{when}</To>}</span>
              </span>
              <span className="drill-what">
                {shortKey(entry.key)}
                <span className="part">
                  {[others && nameOf(catalog.people, personId), branch, agent && `by ${agent}`, toAccept && "To accept", deleted && "Deleted"].filter(Boolean).join(", ")}
                </span>
                <span className="part">
                  <LinkText links={entry} />
                </span>
              </span>
              <span className="drill-time">{formatDuration(entry.end - start)}</span>
            </li>
          );
        })}
      </ul>
      {shown.length < entries.length && (
        <button className="link" onClick={() => setAll(true)}>
          Show all {entries.length}
        </button>
      )}
    </>
  );
}
