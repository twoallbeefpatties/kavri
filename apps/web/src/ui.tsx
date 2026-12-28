import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { SignedOutError } from "./api.js";

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong.");

/** Runs one change at a time and keeps what went wrong next to the form that caused it. */
export function useAction(onSignedOut?: (error: unknown) => void) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const run = useCallback(
    async (work: () => Promise<void>) => {
      setBusy(true);
      setProblem("");
      try {
        await work();
      } catch (error) {
        if (error instanceof SignedOutError && onSignedOut) onSignedOut(error);
        else setProblem(messageOf(error));
      }
      setBusy(false);
    },
    [onSignedOut],
  );
  return { busy, problem, run };
}

export const Problem = ({ text }: { text: string }) =>
  text ? (
    <p className="problem" role="alert">
      {text}
    </p>
  ) : null;

/**
 * Closes something that is open when the person clicks outside it or presses Escape. It listens on the whole page,
 * since Safari does not focus a button that is clicked.
 */
export function useDismiss(open: boolean, box: RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      close();
      box.current?.querySelector<HTMLElement>("[aria-expanded]")?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open, box, close]);
}

/** How long the pointer may be off the button and its text, so it can cross from one to the other. */
const LEAVE_MS = 150;
const GAP = 8;

/** Shows a popover beside something while `open`, and closes it on Escape, on scrolling, and on a click elsewhere. */
function useBeside(open: boolean, box: RefObject<HTMLElement | null>, anchor: RefObject<HTMLElement | null>, tip: RefObject<HTMLElement | null>, hide: () => void) {
  useLayoutEffect(() => {
    const shown = tip.current;
    if (!open || !shown || !anchor.current) return;
    // The browser draws a popover above everything, so no dialog or scrolling table can cut it off.
    shown.showPopover();
    const at = anchor.current.getBoundingClientRect();
    const { width, height } = shown.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    const below = at.bottom + GAP;
    shown.style.left = `${Math.max(GAP, Math.min(at.left - GAP, clientWidth - width - GAP))}px`;
    shown.style.top = `${below + height + GAP > clientHeight && at.top - GAP - height > 0 ? at.top - GAP - height : below}px`;

    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) hide();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Only this closes, not the dialog it is in.
      event.preventDefault();
      event.stopPropagation();
      hide();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape, true);
    // It is placed once, so it would stay behind.
    document.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      if (shown.isConnected) shown.hidePopover();
    };
  }, [open, box, anchor, tip, hide]);
}

/**
 * Help that stays out of the way: a small button that shows a few words. It opens under the pointer, with the
 * keyboard, and on a tap, and a click keeps it open. Never put a warning in one, or anything a person has to know
 * before they act, since many will not open it. Place it beside a label or a heading, never inside, or its name
 * becomes part of theirs.
 */
export function Hint({ about, children }: { about: string; children: ReactNode }) {
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const kept = useRef(false);
  const leaving = useRef<number>(undefined);
  const show = (keep: boolean) => {
    clearTimeout(leaving.current);
    kept.current ||= keep;
    setOpen(true);
  };
  const hide = useCallback(() => {
    clearTimeout(leaving.current);
    kept.current = false;
    setOpen(false);
  }, []);
  useEffect(() => () => clearTimeout(leaving.current), []);

  useBeside(open, box, button, tip, hide);

  return (
    <span
      ref={box}
      className="hint"
      onPointerEnter={(event) => event.pointerType === "mouse" && show(false)}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse" && !kept.current) leaving.current = window.setTimeout(hide, LEAVE_MS);
      }}
      onBlur={(event) => !box.current?.contains(event.relatedTarget as Node | null) && hide()}
    >
      <button
        ref={button}
        type="button"
        aria-label={`About ${about}`}
        aria-describedby={id}
        onFocus={(event) => event.currentTarget.matches(":focus-visible") && show(false)}
        onClick={() => (open && kept.current ? hide() : show(true))}
      >
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
          <circle cx="8" cy="8" r="6.4" />
          <path d="M8 7.4v3.4M8 5v.1" />
        </svg>
      </button>
      <span ref={tip} id={id} role="tooltip" popover="manual" className="tip">
        {children}
      </span>
    </span>
  );
}

/** Long enough that a pointer on its way elsewhere opens nothing. */
const REST_MS = 400;

/**
 * More about a link, once the pointer rests on it or the keyboard is there. Touch goes straight to the page, so never
 * put anything here that the page does not have, and only what this person may see.
 */
export function HoverCard({ card, children }: { card: ReactNode; children: ReactNode }) {
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const waiting = useRef<number>(undefined);
  const after = (ms: number, next: boolean) => {
    clearTimeout(waiting.current);
    waiting.current = window.setTimeout(() => setOpen(next), ms);
  };
  const hide = useCallback(() => {
    clearTimeout(waiting.current);
    setOpen(false);
  }, []);
  useEffect(() => () => clearTimeout(waiting.current), []);
  useBeside(open, box, box, tip, hide);
  return (
    <span
      ref={box}
      aria-describedby={open ? id : undefined}
      onPointerEnter={(event) => event.pointerType === "mouse" && after(REST_MS, true)}
      onPointerLeave={(event) => event.pointerType === "mouse" && after(LEAVE_MS, false)}
      onFocus={(event) => event.target.matches(":focus-visible") && after(REST_MS, true)}
      onBlur={hide}
      onClick={hide}
    >
      {children}
      {open && (
        <span ref={tip} id={id} role="tooltip" popover="manual" className="hover-card">
          {card}
        </span>
      )}
    </span>
  );
}

/** A heading with help beside it. */
export function Heading({ title, hint, level: Level = "h2" }: { title: string; hint: ReactNode; level?: "h1" | "h2" | "h3" }) {
  return (
    <div className="with-hint">
      <Level>{title}</Level>
      <Hint about={title.toLowerCase()}>{hint}</Hint>
    </div>
  );
}

/** The named fields of a form that was just sent. */
export function fieldsOf(event: FormEvent<HTMLFormElement>): (name: string) => string {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  return (name) => String(data.get(name) ?? "");
}

export function Dialog(props: { title: string; closeName?: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} aria-labelledby="dialog-title" onClose={props.onClose}>
      <div className="title">
        <h2 id="dialog-title">{props.title}</h2>
        <button type="button" className="quiet" onClick={() => dialog.current?.close()}>
          {props.closeName ?? "Close"}
        </button>
      </div>
      {props.children}
    </dialog>
  );
}

/** Text to copy elsewhere, such as a token that is shown only once. */
export function CopyText({ label, value }: { label: string; value: string }) {
  const box = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState("");
  async function copy() {
    box.current?.select();
    try {
      // Browsers only allow this on HTTPS and on this computer.
      await navigator.clipboard.writeText(value);
      setCopied("Copied");
    } catch {
      setCopied("Selected. Copy it with your keyboard");
    }
  }
  return (
    <div>
      <div className="copy">
        <input ref={box} readOnly value={value} aria-label={label} onFocus={(event) => event.target.select()} />
        <button type="button" onClick={copy}>
          Copy
        </button>
      </div>
      <p className="muted" role="status">
        {copied || "\u00a0"}
      </p>
    </div>
  );
}
