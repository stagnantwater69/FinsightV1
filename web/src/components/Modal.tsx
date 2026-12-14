import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

/**
 * A general-purpose popup, for content too involved for ConfirmDialog's
 * title/body/two-buttons shape — the Records page's "Add expense" and
 * "Add sales" forms are the first callers.
 *
 * Built on native <dialog> for the same reason ConfirmDialog is: showModal()
 * supplies the focus trap, the Escape handling, and `inert` on everything
 * behind it for free. This is the one place in the app where less custom
 * code is more accessible code.
 *
 * Unlike ConfirmDialog, this is uncontrolled-by-the-provider — each caller
 * owns its own `open` boolean and renders its own <Modal>, because unlike a
 * confirmation (one shape, any caller can share a single queue) a form modal
 * carries its own state (the fields being typed into) that has to live with
 * the caller anyway.
 */
export function Modal({
  open,
  onClose,
  title,
  subtitle,
  size = "default",
  busy = false,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: ReactNode;
  size?: "default" | "wide";
  /** While true (a save in flight), Escape, the backdrop and Close do nothing. */
  busy?: boolean;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  // Per-instance, not a fixed string: several Modals are mounted at once
  // (Records' own add/edit popups plus Quick Add's copies in AppShell), and
  // a shared "modal-title" id resolved every dialog's accessible name to the
  // FIRST heading in the document — the sales popup announced itself as
  // "Add expense" (QA finding WEB-F01).
  const titleId = useId();

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      // `cancel` fires for Escape. Routing it through onClose rather than
      // letting the browser close the dialog on its own keeps the caller's
      // `open` state in sync with what's actually on screen.
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      // A click that lands on the <dialog> element itself (not on the content
      // div inside it) is a click on the ::backdrop — the pseudo-element
      // isn't a separate DOM node, so this is the standard way to detect it.
      onClick={(e) => {
        if (e.target === dialogRef.current && !busy) onClose();
      }}
      // `open:flex`, never plain `flex`: a display value on the closed dialog
      // would override the browser's `display: none` and show it. As a column
      // capped at the dynamic viewport height, the title bar and Close button
      // stay put while only the body scrolls, which matters on a phone held
      // sideways where the whole dialog is ~300px tall.
      className={`modal-dialog max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-2xl border border-paper-200 bg-paper p-0 text-ink-900 shadow-lg open:flex ${
        size === "wide"
          ? "w-[min(48rem,calc(100vw-2rem))]"
          : "w-[min(32rem,calc(100vw-2rem))]"
      }`}
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-paper-200 pl-4 pr-2 py-3 sm:pl-6 sm:pr-4 short:py-2">
        <div className="min-w-0">
          <h2
            id={titleId}
            className="font-display text-lg font-bold tracking-tight text-ink-900"
          >
            {title}
          </h2>
          {subtitle ? <div className="mt-1 break-words text-[13px] leading-5 text-ink-600">{subtitle}</div> : null}
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          aria-label="Close"
          className="tap flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-lg leading-none text-ink-500 transition hover:bg-paper-100 hover:text-ink-800 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
        >
          <X aria-hidden size={18} />
        </button>
      </div>
      <div className="scroll-slim min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6">{children}</div>
      {footer ? <div className="shrink-0 border-t border-paper-200 bg-paper-50 px-4 py-3 sm:px-6 short:py-2">{footer}</div> : null}
    </dialog>
  );
}
