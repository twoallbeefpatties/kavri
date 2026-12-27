import { formatDuration, isWaiting, type Item, type Links, type TimeEntry } from "@kavri/core";
import { useState } from "react";
import { newId, RefusedError } from "./api.js";
import { bulkEdited, decide, undoOf, type BulkChange, type Change } from "./day.js";
import { useChange, useShared } from "./shared.js";
import { Dialog, Problem } from "./ui.js";
import { keyFrom } from "./week.js";
import { choicesOf, find, linksOf, relink, type LinkChange } from "./work.js";

/** The server takes this many at once. */
const BATCH = 500;
const batches = <One,>(items: readonly One[]) =>
  Array.from({ length: Math.ceil(items.length / BATCH) }, (_, index) => items.slice(index * BATCH, (index + 1) * BATCH));
const countOf = (number: number) => `${number} ${number === 1 ? "entry" : "entries"}`;
const isSaved = (item: Item): item is TimeEntry => item.status !== "draft";

/** Changes or deletes the selected time together, with one undo for all of it. `onMerge` adds a button for that. */
export function BulkBar({ items, onDone, onMerge }: { items: readonly Item[]; onDone: () => void; onMerge?: () => void }) {
  const { tell, catalog, known } = useShared();
  const { api, busy, problem, change } = useChange();
  const [open, setOpen] = useState(false);
  const [sure, setSure] = useState(false);
  const [links, setLinks] = useState<LinkChange>({});
  const [label, setLabel] = useState({ key: "", branch: "" });
  const time = items.reduce((sum, { start, end }) => sum + end - start, 0);

  /** Does the work and says what came of it. What was done before a problem can still be taken back. */
  const run = (verb: string, work: (undo: (() => Promise<unknown>)[]) => Promise<{ done: number; locked: number; failure?: unknown }>) =>
    change(async () => {
      const undo: (() => Promise<unknown>)[] = [];
      const { done, locked, failure } = await work(undo);
      if (done > 0 || locked > 0) {
        tell(
          `${verb} ${countOf(done)}${locked > 0 ? `. ${countOf(locked)} left out, in a week submitted for review` : ""}`,
          done > 0
            ? async () => {
                for (const step of undo) await step();
              }
            : undefined,
        );
      }
      if (failure) throw failure;
    }, onDone);

  /** Saves each item by itself, for what the server cannot change on many at once. */
  const saveEach = async (list: readonly Item[], next: (item: Item) => TimeEntry, undo: (() => Promise<unknown>)[]) => {
    let done = 0;
    let locked = 0;
    for (const item of list) {
      const step: Change = { saved: next(item), before: isSaved(item) ? [item] : [] };
      try {
        await api.save(step.saved!);
      } catch (failure) {
        if (!(failure instanceof RefusedError && failure.code === "time_locked")) return { done, locked, failure };
        locked++;
        continue;
      }
      done++;
      const { remove, restore } = undoOf(step);
      undo.push(async () => {
        for (const id of remove) await api.undo(id);
        for (const entry of restore) await api.save(entry);
      });
    }
    return { done, locked };
  };

  /** Only what time is for, which is not a correction. */
  const link = async (entries: readonly TimeEntry[], undo: (() => Promise<unknown>)[]) => {
    const before = new Map(entries.map((entry) => [entry.id, { id: entry.id, ...linksOf(entry), ...(entry.automatic && { automatic: true }) }]));
    let done = 0;
    let locked = 0;
    for (const batch of batches(entries.map((entry) => ({ id: entry.id, ...relink(entry, links, catalog.tasks) })))) {
      try {
        const { skipped } = await api.linkEntries(batch);
        const left = new Set(skipped.map(({ id }) => id));
        const changed = batch.flatMap(({ id }) => (left.has(id) ? [] : [before.get(id)!]));
        done += changed.length;
        locked += skipped.filter(({ reason }) => reason === "locked").length;
        if (changed.length > 0) undo.push(() => api.linkEntries(changed));
      } catch (failure) {
        return { done, locked, failure };
      }
    }
    return { done, locked };
  };

  const save = () =>
    run("Changed", async (undo) => {
      const key = label.key.trim() ? keyFrom(label.key, known) : undefined;
      if (label.key.trim() && !key) throw new Error("Use a name for this, not a web address.");
      const branch = label.branch.trim();
      const wanted: BulkChange = { links, ...(key && { key }), ...(branch && { branch }) };
      const edited = (item: Item) => bulkEdited(item, wanted, catalog.tasks, newId);
      if (key || branch) return saveEach(items, edited, undo);
      const first = await link(items.filter(isSaved), undo);
      if ("failure" in first) return first;
      const rest = await saveEach(items.filter((item) => !isSaved(item)), edited, undo);
      return { ...rest, done: first.done + rest.done, locked: first.locked + rest.locked };
    });
  const remove = () => run("Deleted", (undo) => saveEach(items, (item) => decide(item, { status: "deleted" }, newId), undo));

  const nothing = Object.keys(links).length === 0 && !label.key.trim() && !label.branch.trim();
  return (
    <div className="merge" role="region" aria-label="Selected entries">
      <p>
        <strong>{countOf(items.length)}</strong>, {formatDuration(time)}
      </p>
      <button className="primary" disabled={busy} onClick={() => setOpen(true)}>
        Edit
      </button>
      {onMerge && (
        <button disabled={busy} onClick={onMerge}>
          Merge
        </button>
      )}
      <button className="danger" disabled={busy} onClick={() => (sure ? remove() : setSure(true))} onBlur={() => setSure(false)}>
        {sure ? `Delete ${countOf(items.length)}?` : "Delete"}
      </button>
      <button className="quiet" onClick={onDone}>
        Cancel
      </button>
      {!open && <Problem text={problem} />}
      {open && (
        <Dialog title={`Edit ${countOf(items.length)}`} onClose={() => setOpen(false)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <Fields links={links} onChange={setLinks} />
            <label>
              Repo or label
              <input value={label.key} list="labels" placeholder="Leave as it is" maxLength={500} autoComplete="off" onChange={(event) => setLabel({ ...label, key: event.target.value })} />
            </label>
            <label>
              Branch
              <input value={label.branch} placeholder="Leave as it is" maxLength={500} autoComplete="off" onChange={(event) => setLabel({ ...label, branch: event.target.value })} />
            </label>
            {items.some(isWaiting) && <p className="muted">Time still to accept is accepted too.</p>}
            <Problem text={problem} />
            <div className="buttons">
              <button className="primary" disabled={busy || nothing}>
                {busy ? "Saving…" : "Save"}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}

const KEEP = "keep";

function Fields({ links, onChange }: { links: LinkChange; onChange: (links: LinkChange) => void }) {
  const { catalog } = useShared();
  const set = (key: keyof Links, value: string) => {
    const next = { ...links };
    if (value === KEEP) delete next[key];
    else next[key] = value;
    const task = find(catalog.tasks, next.taskId);
    // A task sets the project, so the two are always shown agreeing.
    if (key === "taskId" && task) next.projectId = task.projectId;
    if (key === "projectId" && task && task.projectId !== next.projectId) delete next.taskId;
    onChange(next);
  };
  const tasks = choicesOf(catalog.tasks, links.taskId).filter(({ projectId }) => !links.projectId || projectId === links.projectId);
  const field = (name: string, key: keyof Links, none: string, list: readonly { id: string; name: string }[]) =>
    list.length > 0 && (
      <label>
        {name}
        <select value={links[key] ?? KEEP} onChange={(event) => set(key, event.target.value)}>
          <option value={KEEP}>Leave as it is</option>
          <option value="">{none}</option>
          {list.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
    );
  return (
    <>
      {field("Project", "projectId", "No project", choicesOf(catalog.projects, links.projectId))}
      {field("Task", "taskId", "No task", tasks.map(({ id, key, name }) => ({ id, name: `${key} ${name}` })))}
      {field("Work type", "workTypeId", "No work type", choicesOf(catalog.workTypes, links.workTypeId))}
    </>
  );
}
