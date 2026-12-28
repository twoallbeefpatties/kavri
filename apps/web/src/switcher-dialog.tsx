import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./icons.js";
import type { Item, Timer, WorkContext } from "@kavri/core";
import { sectionsFor } from "./settings.js";
import { useShared } from "./shared.js";
import { choicesOf, iconOf, search, type Choice } from "./switcher.js";

interface Actions {
  running: Timer | undefined;
  items: readonly Item[];
  onAdd: () => void;
  onStop: () => void;
  onStart: (context: WorkContext, taskId?: string) => void;
}

/** Opens with Ctrl+K, or Command+K on a Mac, from anywhere in the app. */
export function Switcher({ open, onOpen, ...props }: Actions & { open: boolean; onOpen: (open: boolean) => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || event.ctrlKey === event.metaKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      // Another dialog can hold changes that are not saved.
      if (!document.querySelector("dialog[open]:not(.switcher)")) onOpen(!open);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onOpen]);
  return open ? <SwitcherDialog {...props} onClose={() => onOpen(false)} /> : null;
}

function SwitcherDialog({ running, items, onAdd, onStop, onStart, onClose }: Actions & { onClose: () => void }) {
  const { catalog, known, me } = useShared();
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [typed, setTyped] = useState("");
  const [at, setAt] = useState(0);
  useEffect(() => dialog.current?.showModal(), []);

  const choices = useMemo(
    () => choicesOf({ catalog, permissions: me.permissions, known, running, items, me: me.id, sections: sectionsFor(me.permissions) }),
    [catalog, known, me, running, items],
  );
  const found = search(choices, typed, known);
  // The list can get shorter while it is open, when the page loads again.
  const chosen = Math.min(at, found.length - 1);
  useEffect(() => {
    list.current?.children[chosen]?.scrollIntoView({ block: "nearest" });
  }, [chosen, typed]);

  function choose({ act }: Choice) {
    // Closed first, so that focus goes back before another dialog takes it.
    dialog.current?.close();
    if (act === "add") onAdd();
    else if (act === "stop") onStop();
    else if ("open" in act) location.hash = act.open;
    else onStart(act.start, act.taskId);
  }

  return (
    <dialog ref={dialog} className="switcher" aria-label="Quick switcher" onClose={onClose} onClick={(event) => event.target === dialog.current && dialog.current?.close()}>
      <div className="switcher-field">
        <Icon name="search" />
        <input
          role="combobox"
          aria-label="Go to a page, or start a timer"
          aria-expanded="true"
          aria-controls="switcher-list"
          aria-activedescendant={found[chosen] && `switcher-${chosen}`}
          placeholder="Go to a page, or start a timer"
          maxLength={500}
          autoComplete="off"
          autoFocus
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            setAt(0);
          }}
          onKeyDown={(event) => {
            // Enter also ends a word in some keyboards, such as Japanese ones.
            if (event.nativeEvent.isComposing || found.length === 0) return;
            if (event.key === "ArrowDown") setAt((chosen + 1) % found.length);
            else if (event.key === "ArrowUp") setAt((chosen - 1 + found.length) % found.length);
            else if (event.key === "Enter") choose(found[chosen]!);
            else return;
            event.preventDefault();
          }}
        />
        <kbd aria-hidden="true">Esc</kbd>
      </div>
      <ul ref={list} id="switcher-list" role="listbox" aria-label="Choices">
        {found.map((choice, index) => (
          <li key={choice.id} id={`switcher-${index}`} role="option" aria-selected={index === chosen} onClick={() => choose(choice)}>
            <Icon name={iconOf(choice)} />
            <span className="choice">{choice.name}</span>
            <span className="sub">{choice.kind}</span>
            {index === chosen && <Icon name="enter" />}
          </li>
        ))}
      </ul>
      {found.length === 0 && <p className="muted">Nothing found.</p>}
    </dialog>
  );
}
