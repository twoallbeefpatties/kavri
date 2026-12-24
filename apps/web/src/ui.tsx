import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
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
