import { formatDuration, shortKey } from "@kavri/core";
import { createContext, useContext, useId, useState, type ReactNode } from "react";
import { dateText, timesOf, weekdayDate } from "./format.js";
import { Chevron } from "./icons.js";
import { LinkText } from "./links.js";
import { sharedBy, stretchesOf, type Fact, type Listed, type Stretch } from "./report.js";
import { To, useRemembered, useShared } from "./shared.js";
import { linksOf, nameOf } from "./work.js";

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
              <Chevron size={16} />
            </button>
            <span>{title}</span>
          </span>
        </th>
        {children}
      </tr>
      {open && (
        <tr className="drill" id={list}>
          <td colSpan={columns}>
            <div className="entries">
              <Entries id={props.id} name={name} entries={entries} />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

/** What an entry is for, without what the list or the row already says. */
function useWhat() {
  const { catalog, me } = useShared();
  return (entry: Listed, says: (fact: Fact) => boolean, known: readonly string[] = []): ReactNode => {
    const { personId, key, branch, agent, projectId, taskId, workTypeId, toAccept } = entry;
    const words = [
      says("personId") && personId !== undefined && personId !== me.id && nameOf(catalog.people, personId),
      says("key") && shortKey(key),
      says("branch") && branch,
      says("agent") && agent && `by ${agent}`,
    ].filter((word): word is string => !!word && !known.includes(word));
    const links = linksOf({
      ...(says("projectId") && projectId && !known.includes(nameOf(catalog.projects, projectId)) && { projectId }),
      ...(says("taskId") && taskId && { taskId }),
      ...(says("workTypeId") && workTypeId && !known.includes(nameOf(catalog.workTypes, workTypeId)) && { workTypeId }),
    });
    const waits = says("toAccept") && toAccept;
    const linked = Object.keys(links).length > 0;
    if (words.length === 0 && !linked && !waits) return null;
    return (
      <>
        {words.join(" · ")}
        {words.length > 0 && linked && " · "}
        <LinkText links={links} />
        {waits && <span className="badge waiting">To accept</span>}
      </>
    );
  };
}

function Entries({ id: row, name, entries }: { id: string; name: string; entries: readonly Listed[] }) {
  const { me } = useShared();
  const [all, setAll] = useState(false);
  const [opened, setOpened] = useRemembered<string[]>(`stretches ${row}`, []);
  const what = useWhat();
  const picking = useContext(Picking);
  const ids = [...new Set(entries.flatMap(({ id, saved }) => (saved ? [id] : [])))];

  const shared = sharedBy(entries);
  const common = entries[0] && what(entries[0], (fact) => shared.includes(fact), name.split(", "));
  // Where entries are selected, each needs its own box.
  const stretches = stretchesOf(entries, !picking);
  const shown = all ? stretches : stretches.slice(0, FIRST);
  const dayTimes = new Map<number, number>();
  for (const { day, time } of stretches) dayTimes.set(day, (dayTimes.get(day) ?? 0) + time);

  const line = ({ entries: own, day, start, end, time }: Stretch, { heads = false, inside = false }) => {
    const entry = own[0]!;
    const key = `${entry.id}-${start}`;
    const date = weekdayDate.format(day);
    const when = timesOf({ start, end });
    const others = entry.personId !== undefined && entry.personId !== me.id;
    const about = what(entry, (fact) => !shared.includes(fact));
    const isOpen = opened.includes(key);
    const times = (
      <>
        {!heads && <span className="unseen">{date}, </span>}
        {when}
      </>
    );
    return (
      <li key={inside ? `in ${key}` : key} className={[heads && "new-day", inside && "inside"].filter(Boolean).join(" ") || undefined}>
        {heads && (
          <span className="drill-day">
            {date}
            {/* The total of a single line is already beside it. */}
            {stretches.filter((one) => one.day === day).length > 1 && <span className="day-sum">{formatDuration(dayTimes.get(day)!)}</span>}
          </span>
        )}
        <span className="drill-when">
          {picking && (
            <input
              type="checkbox"
              aria-label={`Select ${shortKey(entry.key)}, ${date}, ${when}`}
              title={entry.saved ? undefined : "It can be changed here once it is saved"}
              disabled={!entry.saved}
              checked={picking.selected.has(entry.id)}
              onChange={(event) => picking.onSelect(withPicked(picking.selected, [entry.id], event.target.checked))}
            />
          )}
          {/* Someone else's timesheet is their own. */}
          <span>{others ? times : <To to={entryPlace(entry)}>{times}</To>}</span>
        </span>
        {(about || own.length > 1) && !inside && (
          <span className="drill-what">
            {about && <span>{about}</span>}
            {own.length > 1 && (
              <button
                className="count"
                aria-expanded={isOpen}
                aria-label={`${own.length} entries, ${date}, ${when}`}
                onClick={() => setOpened(isOpen ? opened.filter((one) => one !== key) : [...opened, key])}
              >
                {own.length} entries
                <Chevron />
              </button>
            )}
          </span>
        )}
        <span className="drill-time">{formatDuration(time)}</span>
      </li>
    );
  };

  return (
    <>
      {common && (
        <p className="drill-what common muted">
          <span className="unseen">All of it: </span>
          {common}
        </p>
      )}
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
        {shown.flatMap((stretch, index) => [
          line(stretch, { heads: stretch.day !== shown[index - 1]?.day }),
          ...(stretch.entries.length > 1 && opened.includes(`${stretch.entries[0]!.id}-${stretch.start}`)
            ? stretchesOf(stretch.entries, false).map((one) => line(one, { inside: true }))
            : []),
        ])}
      </ul>
      {shown.length < stretches.length && (
        <button className="link" onClick={() => setAll(true)}>
          Show all {entries.length}
        </button>
      )}
    </>
  );
}
