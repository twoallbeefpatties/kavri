import { formatDuration, itemsOf, shortKey } from "@kavri/core";
import { useState } from "react";
import { fullDate, timesOf } from "./format.js";
import { planImport, readCsv, spanOf, type CsvFile, type DateOrder, type ImportPlan, type SkipReason } from "./import.js";
import { LinkText } from "./links.js";
import { chunksOf, joinReviews } from "./report.js";
import { Table, useChange, useLoad, useShared } from "./shared.js";
import { Problem } from "./ui.js";
import type { Catalog } from "./work.js";

const MAX_BYTES = 20 * 1024 * 1024;
const BATCH = 500;
const SAMPLE = 5;

const REASONS: Record<SkipReason | "locked", [one: string, many: string]> = {
  known: ["was imported before", "were imported before"],
  overlap: ["is at the same time as an entry you already have", "are at the same time as entries you already have"],
  locked: ["is in a week you submitted for review", "are in weeks you submitted for review"],
  unread: ["has a date or time that could not be read", "have a date or time that could not be read"],
  empty: ["has no time on it", "have no time on them"],
  future: ["has not happened yet", "have not happened yet"],
  waiting: ["was never accepted", "were never accepted"],
  full: ["has no start time and does not fit in its day", "have no start times and do not fit in their days"],
};
type Skipped = Partial<Record<keyof typeof REASONS, number>>;

const lines = (count: number) => `${count} ${count === 1 ? "line" : "lines"}`;
const entriesText = (count: number) => `${count} ${count === 1 ? "entry" : "entries"}`;

export function ImportCard() {
  const [file, setFile] = useState<CsvFile & { name: string }>();
  const [problem, setProblem] = useState("");
  const [done, setDone] = useState<{ ids: string[]; skipped: Skipped; undone?: number }>();
  const undo = useChange();

  async function read(chosen: File | undefined) {
    setFile(undefined);
    setDone(undefined);
    setProblem("");
    if (!chosen) return;
    if (chosen.size > MAX_BYTES) return setProblem("That file is larger than 20 MB. Export a shorter period.");
    const found = readCsv(await chosen.text());
    if (!found) setProblem("That file has no columns for dates and time. Export a detailed report as CSV, then try again.");
    else if (found.rows.length === 0) setProblem("That file has no lines in it.");
    else setFile({ ...found, name: chosen.name });
  }

  return (
    <section className="card">
      <h2>Import time</h2>
      <p className="muted">
        Bring in time from a CSV file. Detailed exports from Harvest, Toggl, Clockify, and Kavri work, and so does your
        own file with a date, a project, and either hours or start and end times.
      </p>
      <label className="file">
        CSV file
        <input
          type="file"
          accept=".csv,text/csv"
          onChange={(event) => {
            void read(event.target.files?.[0]);
            // Choosing the same file again should read it again.
            event.target.value = "";
          }}
        />
      </label>
      <Problem text={problem || undo.problem} />
      {file && (
        <Preview
          key={file.name + file.rows.length}
          file={file}
          onCancel={() => setFile(undefined)}
          onDone={(result) => {
            setFile(undefined);
            setDone(result);
          }}
        />
      )}
      {done && (
        <div role="status">
          <p>
            <strong>{done.undone === undefined ? `Added ${entriesText(done.ids.length)}.` : `Removed ${entriesText(done.undone)}.`}</strong>{" "}
            {done.undone === undefined && done.ids.length > 0 && (
              <button
                disabled={undo.busy}
                onClick={() =>
                  undo.change(async () => {
                    // Kept apart from the page's own Undo, since there can be thousands.
                    let undone = 0;
                    for (const part of partsOf(done.ids)) undone += (await undo.api.removeEntries(part)).removed;
                    setDone({ ...done, undone });
                  })
                }
              >
                Undo import
              </button>
            )}
          </p>
          <Skips skipped={done.skipped} />
        </div>
      )}
    </section>
  );
}

const partsOf = <Item,>(items: readonly Item[]) =>
  Array.from({ length: Math.ceil(items.length / BATCH) }, (_, index) => items.slice(index * BATCH, (index + 1) * BATCH));

function Skips({ skipped }: { skipped: Skipped }) {
  const reasons = (Object.keys(REASONS) as (keyof typeof REASONS)[]).filter((reason) => skipped[reason]);
  if (reasons.length === 0) return null;
  return (
    <>
      <p>Left out:</p>
      <ul>
        {reasons.map((reason) => (
          <li key={reason}>
            {lines(skipped[reason]!)} that {REASONS[reason][skipped[reason] === 1 ? 0 : 1]}
          </li>
        ))}
      </ul>
    </>
  );
}

function Preview(props: {
  file: CsvFile & { name: string };
  onCancel: () => void;
  onDone: (result: { ids: string[]; skipped: Skipped }) => void;
}) {
  const { file } = props;
  const { me, catalog, known, now, manages, stamp } = useShared();
  const [order, setOrder] = useState<DateOrder>(file.order);
  const [who, setWho] = useState(file.people.length > 1 ? "" : (file.people[0] ?? ""));
  const [create, setCreate] = useState(manages);
  const { busy, problem, change, api } = useChange();

  const span = spanOf(file, order);
  const review = useLoad(`import:${span?.start}:${span?.end}`, async (api) =>
    joinReviews(await Promise.all((span ? chunksOf(span) : []).map((chunk) => api.review(chunk.start, chunk.end)))),
  );
  const choosing = file.people.length > 1 && !who;
  const plan: ImportPlan | undefined =
    review && stamp && !choosing
      ? planImport(file, {
          order,
          who,
          existing: itemsOf(review),
          catalog,
          known,
          personId: me.id,
          now,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        })
      : undefined;

  const run = () =>
    change(async () => {
      let { entries } = plan!;
      if (create && plan!.missing.length > 0) {
        const added = await addMissing(plan!.missing);
        const again = planImport(file, {
          order,
          who,
          existing: itemsOf(review!),
          catalog: added,
          known,
          personId: me.id,
          now,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
        entries = again.entries;
      }
      const ids = new Set(entries.map((entry) => entry.id));
      const skipped: Skipped = { ...plan!.skipped };
      for (const part of partsOf(entries)) {
        for (const { id, reason } of (await api.importEntries(part)).skipped) {
          ids.delete(id);
          skipped[reason] = (skipped[reason] ?? 0) + 1;
        }
      }
      props.onDone({ ids: [...ids], skipped });
    });

  /** Adds the clients and projects that are not here yet, then reads the list again. */
  async function addMissing(missing: ImportPlan["missing"]): Promise<Catalog> {
    const clients = new Map(catalog.clients.map(({ id, name }) => [name.toLowerCase(), id]));
    for (const { client, project } of missing) {
      if (client && !clients.has(client.toLowerCase())) {
        clients.set(client.toLowerCase(), (await api.add("clients", { name: client.slice(0, 100) })).id);
      }
      const clientId = clients.get(client.toLowerCase());
      await api.add("projects", { name: project.slice(0, 100), ...(clientId && { clientId }) });
    }
    return api.catalog();
  }

  const time = plan?.entries.reduce((sum, entry) => sum + entry.end - entry.start, 0) ?? 0;
  const [first, last] = [plan?.entries[0], plan?.entries.at(-1)];
  return (
    <div className="import">
      <h3>{file.name}</h3>
      {(file.unclear || file.people.length > 1) && (
        <div className="group">
          {file.unclear && (
            <label>
              Dates are written{" "}
              <select value={order} onChange={(event) => setOrder(event.target.value as DateOrder)}>
                <option value="mdy">Month first</option>
                <option value="dmy">Day first</option>
              </select>
            </label>
          )}
          {file.people.length > 1 && (
            <label>
              Which one is you?{" "}
              <select value={who} onChange={(event) => setWho(event.target.value)}>
                <option value="">Choose</option>
                {file.people.map((person) => (
                  <option key={person}>{person}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {choosing && <p className="muted">This file has time from several people. Only your own can be imported.</p>}
      {!choosing && !plan && <p className="muted">Checking the time you already have…</p>}
      {plan && (
        <>
          {first && last ? (
            <p>
              <strong>
                {entriesText(plan.entries.length)}, {formatDuration(time)}
              </strong>
              , {fullDate.formatRange(first.start, last.start)}. They are accepted right away.
            </p>
          ) : (
            <p>There is nothing new to import in this file.</p>
          )}
          {plan.placed > 0 && (
            <p className="notice">
              {lines(plan.placed)} {plan.placed === 1 ? "has" : "have"} a day but no start time. Each day starts at 9:00
              and goes on from there, around the time you already have. The lengths are exact, but the times are not.
            </p>
          )}
          {plan.covered > 0 && (
            <p className="notice">These take the place of {formatDuration(plan.covered)} that was recorded and is not saved yet.</p>
          )}
          <Skips skipped={plan.skipped} />
          {plan.missing.length > 0 &&
            (manages ? (
              <label className="check">
                <input type="checkbox" checked={create} onChange={(event) => setCreate(event.target.checked)} />
                <span>
                  Add the {plan.missing.length === 1 ? "project that is" : `${plan.missing.length} projects that are`} not here yet
                  <span className="sub">{namesOf(plan.missing)}</span>
                </span>
              </label>
            ) : (
              <p className="muted">
                These projects are not in Kavri, so their time comes in without one: {namesOf(plan.missing)}
              </p>
            ))}
          {plan.entries.length > 0 && (
            <Table plain head={["Day", "When", "Label", "For"]} text={[2, 3, 4]}>
              {plan.entries.slice(0, SAMPLE).map((entry) => (
                <tr key={entry.id}>
                  <td>{fullDate.format(entry.start)}</td>
                  <td>{timesOf(entry)}</td>
                  <td>{shortKey(entry.context.key)}</td>
                  <td>
                    <LinkText links={entry} />
                  </td>
                </tr>
              ))}
            </Table>
          )}
          {plan.entries.length > SAMPLE && <p className="muted">And {plan.entries.length - SAMPLE} more.</p>}
        </>
      )}
      <Problem text={problem} />
      <div className="group">
        <button className="primary" disabled={busy || !plan?.entries.length} onClick={run}>
          {busy ? "Importing…" : "Import"}
        </button>
        <button disabled={busy} onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function namesOf(missing: ImportPlan["missing"]) {
  const names = missing.slice(0, 5).map(({ client, project }) => (client ? `${project} (${client})` : project));
  return names.join(", ") + (missing.length > 5 ? `, and ${missing.length - 5} more` : "");
}
