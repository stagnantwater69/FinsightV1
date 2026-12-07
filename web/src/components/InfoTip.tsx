import { Info } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Modal } from "./Modal";

/**
 * The (i) next to a figure or heading: a short guide to what it is and how
 * FinSight works it out, in a centred popup (the app's Modal).
 *
 * Portalled to <body> because the (i) often sits inside a label, table header
 * or uppercase heading whose clicks and text styles the popup must not inherit.
 * Closing returns focus to the (i).
 */
export function InfoTip({ title, label, children }: { title: string; label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        // -m-3 keeps the 44px target without growing the label row.
        className="-m-3 inline-flex min-h-tap min-w-tap shrink-0 items-center justify-center rounded-lg align-middle normal-case tracking-normal text-ink-500 transition-colors hover:text-ink-800"
      >
        <Info aria-hidden className="h-4 w-4" strokeWidth={1.75} />
      </button>
      {open
        ? createPortal(
            <Modal open onClose={close} title={title}>
              <div className="space-y-3 text-left text-sm font-normal normal-case leading-relaxed tracking-normal text-ink-600">
                {children}
              </div>
            </Modal>,
            document.body,
          )
        : null}
    </>
  );
}
