import { formatDuration, type Links, type TimeEntry } from "@kavri/core";
import { useState } from "react";
import { useChange, useShared } from "./shared.js";
import { Dialog, Problem } from "./ui.js";
import { choicesOf, find, linksOf, relink, type LinkChange } from "./work.js";

/** The server takes this many at once. */
const BATCH = 500;
const batches = <Item,>(items: readonly Item[]) =>
  Array.from({ length: Math.ceil(items.length / BATCH) }, (_, index) => items.slice(index * BATCH, (index + 1) * BATCH));

/** Says what several entries are for at once, with one undo for all of them. */
export function LinkChanger({ entries, onDone }: { entries: readonly TimeEntry[]; onDone: () => void }) {
  const { tell, catalog } = useShared();
  const { api, busy, problem, change } = useChange();
  const [open, setOpen] = useState(false);
  const [links, setLinks] = useState<LinkChange>({});
  const time = entries.reduce((sum, { start, end }) => sum + end - start, 0);

  const save = () => {
    const changes = entries.map((entry) => ({ id: entry.id, ...relink(entry, links, catalog.tasks) }));
    const before = new Map(entries.map((entry) => [entry.id, { id: entry.id, ...linksOf(entry), ...(entry.automatic && { automatic: true }) }]));
    change(async () => {
      const done: string[] = [];
      let locked = 0;
      let failure: unknown;
      try {
        for (const batch of batches(changes)) {
          const { skipped } = await api.linkEntries(batch);
          const left = new Set(skipped.map(({ id }) => id));
          done.push(...batch.flatMap(({ id }) => (left.has(id) ? [] : [id])));
          locked += skipped.filter(({ reason }) => reason === "locked").length;
        }
      } catch (error) {
        failure = error;
      }
      const count = (number: number) => `${number} ${number === 1 ? "entry" : "entries"}`;
      const undo = async () => {
        for (const batch of batches(done.map((id) => before.get(id)!))) await api.linkEntries(batch);
      };
      if (done.length > 0 || locked > 0) {
        tell(
          `Changed ${count(done.length)}${locked > 0 ? `. ${count(locked)} left out, in a week submitted for review` : ""}`,
          done.length > 0 ? undo : undefined,
        );
      }
      // What was changed before the problem can still be taken back.
      if (failure) throw failure;
    }, onDone);
  };

  return (
    <div className="merge" role="region" aria-label="Selected entries">
      <p>
        <strong>
          {entries.length} {entries.length === 1 ? "entry" : "entries"}
        </strong>
        , {formatDuration(time)}
      </p>
      <button className="primary" onClick={() => setOpen(true)}>
        Change what they are for
      </button>
      <button className="quiet" onClick={onDone}>
        Cancel
      </button>
      {open && (
        <Dialog title={`Change ${entries.length} ${entries.length === 1 ? "entry" : "entries"}`} onClose={() => setOpen(false)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <Fields links={links} onChange={setLinks} />
            <p className="muted">Only this changes. Times and labels stay as they are.</p>
            <Problem text={problem} />
            <div className="buttons">
              <button className="primary" disabled={busy || Object.keys(links).length === 0}>
                Change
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
