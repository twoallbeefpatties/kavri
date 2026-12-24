import { LONG_MS, shortKey, type NewMark, type Timer, type WorkContext } from "@kavri/core";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { newId, type Api } from "./api.js";
import { Icon } from "./icons.js";
import { useShared } from "./shared.js";
import { useDismiss } from "./ui.js";
import { keyFrom } from "./week.js";
import { find, labelFor } from "./work.js";

export const PlayIcon = () => (
  <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10">
    <path d="M2 1l7 4-7 4z" fill="currentColor" />
  </svg>
);
export const StopIcon = () => (
  <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10">
    <rect width="10" height="10" rx="1.5" fill="currentColor" />
  </svg>
);

/** Sends timer marks. One that may have arrived already keeps its ID, so trying again cannot count it twice. */
export function useTimerMarks(api: Api) {
  const unsure = useRef<{ what: string; id: string }>(undefined);
  return async (context?: WorkContext, taskId?: string) => {
    const what = JSON.stringify(context ? [context, taskId] : "stop");
    const id = unsure.current?.what === what ? unsure.current.id : newId();
    unsure.current = { what, id };
    const common = {
      id,
      at: Date.now(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      actor: { type: "person" as const },
    };
    const mark: NewMark = context ? { ...common, kind: "start", context, ...(taskId && { taskId }) } : { ...common, kind: "stop" };
    await api.mark(mark);
    unsure.current = undefined;
  };
}

/** Changes a note, or takes a note or commit off the timesheet. */
export type Correction = { kind: "edit"; target: string; text: string } | { kind: "remove" | "restore"; target: string };

export const correctionMark = (correction: Correction): NewMark => ({
  id: newId(),
  at: Date.now(),
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  actor: { type: "person" },
  ...correction,
});

export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  const two = (value: number) => String(value).padStart(2, "0");
  return (
    <span className="clock" role="timer">
      {two(Math.floor(seconds / 3600))}:{two(Math.floor(seconds / 60) % 60)}:{two(seconds % 60)}
    </span>
  );
}

export function TimerPanel(props: {
  running: Timer | undefined;
  last: Timer | undefined;
  now: number;
  known: readonly string[];
  busy: boolean;
  onStart: (context: WorkContext, taskId?: string) => void;
  onStop: () => void;
  onAdd: () => void;
}) {
  const { running, last, known, busy } = props;
  const { catalog, me } = useShared();
  const [taskId, setTaskId] = useState("");
  const [typed, setTyped] = useState<string>();
  const [problem, setProblem] = useState("");
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) box.current?.querySelector("input")?.focus();
  }, [open]);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, box, close);

  const addTime = (
    <button className="round" onClick={props.onAdd} aria-label="Add time" title="Add time">
      <Icon name="add" />
    </button>
  );

  if (running) {
    const task = find(catalog.tasks, running.taskId);
    return (
      <div className="timer running">
        <div className="what">
          <span className="name">{shortKey(running.context.key)}</span>
          {(task || running.context.branch) && (
            <span className="name">{task ? `${task.key} ${task.name}` : running.context.branch}</span>
          )}
          {props.now - running.start >= LONG_MS && <span className="long">Long: check this</span>}
        </div>
        <div className="shortcuts">
          <button className="pill" disabled={busy} onClick={props.onStop} aria-label="Stop timer" title={`Stop timer: ${shortKey(running.context.key)}`}>
            <StopIcon /> <Elapsed since={running.start} />
          </button>
          {addTime}
        </div>
      </div>
    );
  }

  // The person's own tasks first, since those are the likely ones.
  const tasks = catalog.tasks
    .filter((task) => !task.archived && task.column !== "done")
    .sort((a, b) => Number(b.personId === me.id) - Number(a.personId === me.id));
  const value = typed ?? (last ? shortKey(last.context.key) : "");
  function submit(event: FormEvent) {
    event.preventDefault();
    const key = keyFrom(value, known);
    if (!key) return setProblem("Use a name for this, not a web address.");
    setProblem("");
    setTyped(undefined);
    setTaskId("");
    setOpen(false);
    props.onStart({ key }, taskId || undefined);
  }
  return (
    <div
      className="timer"
      ref={box}
    >
      <div className="shortcuts">
        <button className="pill" aria-label="Timer" title="Timer" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="timesheet" /> <span>Timer</span>
        </button>
        {addTime}
      </div>
      <form className={open ? "timer-form open" : "timer-form"} onSubmit={submit}>
        <label htmlFor="timer-label">What are you working on?</label>
        <input
          id="timer-label"
          list="labels"
          value={value}
          onChange={(event) => setTyped(event.target.value)}
          onFocus={(event) => event.target.select()}
          placeholder="Repo or label"
          maxLength={500}
          autoComplete="off"
          required
        />
        {tasks.length > 0 && (
          <select
            aria-label="Task"
            value={taskId}
            onChange={(event) => {
              const task = find(catalog.tasks, event.target.value);
              setTaskId(task?.id ?? "");
              if (task) setTyped(shortKey(labelFor(find(catalog.projects, task.projectId))));
            }}
          >
            <option value="">No task</option>
            {tasks.map(({ id, key, name }) => (
              <option key={id} value={id}>
                {key} {name}
              </option>
            ))}
          </select>
        )}
        <button className="primary" disabled={busy}>
          <PlayIcon /> Start timer
        </button>
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
      </form>
    </div>
  );
}
