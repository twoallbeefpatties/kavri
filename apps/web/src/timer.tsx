import { shortKey, type NewMark, type Timer, type WorkContext } from "@tymora/core";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { newId, type Api } from "./api.js";
import { keyFrom } from "./week.js";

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
  return async (context?: WorkContext) => {
    const what = JSON.stringify(context ?? "stop");
    const id = unsure.current?.what === what ? unsure.current.id : newId();
    unsure.current = { what, id };
    const common = {
      id,
      at: Date.now(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      actor: { type: "person" as const },
    };
    const mark: NewMark = context ? { ...common, kind: "start", context } : { ...common, kind: "stop" };
    await api.mark(mark);
    unsure.current = undefined;
  };
}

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
  known: readonly string[];
  busy: boolean;
  onStart: (context: WorkContext) => void;
  onStop: () => void;
}) {
  const { running, last, known, busy } = props;
  const [typed, setTyped] = useState<string>();
  const [problem, setProblem] = useState("");

  if (running) {
    return (
      <div className="timer running">
        <div className="what">
          <Elapsed since={running.start} />
          <span className="name">{shortKey(running.context.key)}</span>
          {running.context.branch && <span className="name">{running.context.branch}</span>}
        </div>
        <button disabled={busy} onClick={props.onStop}>
          <StopIcon /> Stop timer
        </button>
      </div>
    );
  }

  const value = typed ?? (last ? shortKey(last.context.key) : "");
  function submit(event: FormEvent) {
    event.preventDefault();
    const key = keyFrom(value, known);
    if (!key) return setProblem("Use a name for this, not a web address.");
    setProblem("");
    setTyped(undefined);
    props.onStart({ key });
  }
  return (
    <form className="timer" onSubmit={submit}>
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
      <button className="primary" disabled={busy}>
        <PlayIcon /> Start timer
      </button>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}
