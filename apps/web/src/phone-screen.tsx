import { formatDuration, isWaiting, LONG_MS, shortKey, total, type Item, type Range, type Timer } from "@kavri/core";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { newId } from "./api.js";
import { timesOf } from "./format.js";
import { Icon } from "./icons.js";
import { switchesOf } from "./phone.js";
import { useChange, useShared } from "./shared.js";
import { Elapsed, PlayIcon, StopIcon } from "./timer.js";
import { Dialog, Problem } from "./ui.js";
import { keyFrom, overlapping } from "./week.js";
import { find } from "./work.js";

const KEY = "kavri.phone";

/** A touch screen the size of a phone, whichever way it is held. A narrow window on a computer is not one. */
export const onPhone = window.matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 600;

/** Whether to show the simple screen here, which the phone remembers. */
export function useSimple(): [boolean, (simple: boolean) => void] {
  const [simple, setSimple] = useState(() => onPhone && localStorage.getItem(KEY) !== "full");
  return [
    simple,
    (wanted) => {
      localStorage.setItem(KEY, wanted ? "simple" : "full");
      setSimple(onPhone && wanted);
    },
  ];
}

/** Only what a phone is for: the timer, what was forgotten, and a look at today. */
export function PhoneScreen(props: {
  running: Timer | undefined;
  /** This person's time lately, with the timer that runs. */
  items: readonly Item[];
  today: Range;
  busy: boolean;
  loaded: boolean;
  alert: ReactNode;
  account: ReactNode;
  onStop: () => void;
  onAdd: () => void;
  onEdit: (item: Item) => void;
  onFull: () => void;
}) {
  const { running, today, busy } = props;
  const { catalog, me, now, known, startTimer } = useShared();
  const [noting, setNoting] = useState(false);
  const [other, setOther] = useState(false);
  const task = find(catalog.tasks, running?.taskId);
  const live = (item: Item) => running !== undefined && item.end > running.start && item.start >= running.start;
  const items = overlapping(props.items, today).sort((a, b) => b.start - a.start);
  return (
    <>
      <header className="phone-head">
        <p className="brand">
          <img src="/icon.svg" alt="" width="24" height="24" /> <span>Kavri</span>
        </p>
        {props.account}
      </header>
      <main>
        {props.alert}
        {!props.loaded && !props.alert && <p className="muted">Loading…</p>}
        {props.loaded && (
          <>
            <section className={running ? "phone-timer running" : "phone-timer"}>
              {running && <Elapsed since={running.start} />}
              <h1>{running ? shortKey(running.context.key) : "No timer running"}</h1>
              {task && (
                <p className="muted">
                  {task.key} {task.name}
                </p>
              )}
              {running && now - running.start >= LONG_MS && <p className="long">Long: check this</p>}
              {running && (
                <button className="stop" disabled={busy} onClick={props.onStop}>
                  <StopIcon /> Stop
                </button>
              )}
            </section>
            <h2>{running ? "Switch to" : "Start"}</h2>
            <div className="phone-switches">
              {switchesOf({ items: props.items, running, catalog, me: me.id }).map(({ id, name, about, context, taskId }) => (
                <button key={id} disabled={busy} onClick={() => startTimer(context, taskId)}>
                  <PlayIcon />
                  <span>
                    {name}
                    {about && <span className="sub">{about}</span>}
                  </span>
                </button>
              ))}
              <button disabled={busy} onClick={() => setOther(true)}>
                <PlayIcon /> <span>Something else…</span>
              </button>
            </div>
            <div className="phone-more">
              <button onClick={props.onAdd}>
                <Icon name="add" /> Add time
              </button>
              <button onClick={() => setNoting(true)}>
                <Icon name="add" /> Add note
              </button>
            </div>
            <h2 className="phone-today">
              Today <span>{formatDuration(total(items, today))}</span>
            </h2>
            {items.length === 0 && <p className="muted">Nothing yet.</p>}
            <ul className="phone-items">
              {items.map((item) => {
                const text = (
                  <>
                    <span>
                      {shortKey(item.context.key)}
                      <span className="sub">
                        {live(item) ? "Running" : timesOf(item)}
                        {isWaiting(item) && !live(item) && " · To accept"}
                      </span>
                    </span>
                    <span>{formatDuration(total([item], today))}</span>
                  </>
                );
                return (
                  <li key={item.id}>
                    {live(item) ? <div>{text}</div> : <button onClick={() => props.onEdit(item)}>{text}</button>}
                  </li>
                );
              })}
            </ul>
          </>
        )}
        <button className="link phone-full" onClick={props.onFull}>
          Full site
        </button>
      </main>
      {noting && <AddNote onClose={() => setNoting(false)} />}
      {other && (
        <StartOther
          known={known}
          onClose={() => setOther(false)}
          onStart={(key) => {
            setOther(false);
            startTimer({ key });
          }}
        />
      )}
    </>
  );
}

function StartOther({ known, onStart, onClose }: { known: readonly string[]; onStart: (key: string) => void; onClose: () => void }) {
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState("");
  function submit(event: FormEvent) {
    event.preventDefault();
    const key = keyFrom(typed, known);
    if (key) onStart(key);
    else setProblem("Use a name for this, not a web address.");
  }
  return (
    <Dialog title="Start a timer" onClose={onClose}>
      <form onSubmit={submit}>
        <label>
          What are you working on?
          <input list="labels" value={typed} onChange={(event) => setTyped(event.target.value)} maxLength={500} autoComplete="off" autoFocus required />
        </label>
        <Problem text={problem} />
        <button className="primary">Start timer</button>
      </form>
    </Dialog>
  );
}

function AddNote({ onClose }: { onClose: () => void }) {
  const { tell } = useShared();
  const { api, busy, problem, change } = useChange();
  const [text, setText] = useState("");
  // The same one for each try, so a note that arrived without an answer is not added twice.
  const mark = useRef({ id: newId(), at: Date.now(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  return (
    <Dialog title="Add note" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          change(
            () => api.mark({ ...mark.current, actor: { type: "person" }, kind: "note", text: text.trim() }),
            () => {
              tell("Noted");
              onClose();
            },
          );
        }}
      >
        <label>
          What happened?
          <input value={text} onChange={(event) => setText(event.target.value)} maxLength={2000} pattern=".*\S.*" autoComplete="off" autoFocus required />
        </label>
        <Problem text={problem} />
        <button className="primary" disabled={busy}>
          Save note
        </button>
      </form>
    </Dialog>
  );
}
