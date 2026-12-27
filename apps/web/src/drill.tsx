import { formatDuration, shortKey } from "@kavri/core";
import { useId, useState, type ReactNode } from "react";
import { dateText, timesOf, weekdayDate } from "./format.js";
import { LinkText } from "./links.js";
import type { Listed } from "./report.js";
import { To, useRemembered, useShared } from "./shared.js";
import { nameOf } from "./work.js";

/** A long period can have thousands. */
const FIRST = 50;

/** The day an entry is on in the timesheet, with that entry marked. */
export const entryPlace = ({ id, day }: { id: string; day: number }) => `timesheet/${dateText(day)}/${encodeURIComponent(id)}`;

/**
 * A row of a table that opens to show the entries behind its numbers. `children` are the cells after the first.
 * `id` is unique on the page, so that going back finds the row open again.
 */
export function DrillRow(props: { id: string; name: string; title: ReactNode; entries: readonly Listed[]; columns: number; children: ReactNode }) {
  const { name, title, entries, columns, children } = props;
  const [open, setOpen] = useRemembered(`row ${props.id}`, false);
  const list = useId();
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
          setOpen(!open);
        }}
      >
        <th scope="row">
          <span className="pick">
            <button className="chevron" aria-expanded={open} aria-controls={open ? list : undefined} aria-label={`Entries of ${name}`} onClick={() => setOpen(!open)}>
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

function Entries({ name, entries }: { name: string; entries: readonly Listed[] }) {
  const { catalog, me } = useShared();
  const [all, setAll] = useState(false);
  const shown = all ? entries : entries.slice(0, FIRST);
  return (
    <>
      <ul aria-label={`Entries of ${name}`}>
        {shown.map((entry) => {
          const { id, start, personId, agent, branch, toAccept } = entry;
          const when = `${weekdayDate.format(start)}, ${timesOf(entry)}`;
          const others = personId !== undefined && personId !== me.id;
          return (
            <li key={`${id}-${start}`}>
              {/* Someone else's timesheet is their own. */}
              <span className="drill-when">{others ? when : <To to={entryPlace(entry)}>{when}</To>}</span>
              <span className="drill-what">
                {shortKey(entry.key)}
                <span className="part">
                  {[others && nameOf(catalog.people, personId), branch, agent && `by ${agent}`, toAccept && "To accept"].filter(Boolean).join(", ")}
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
