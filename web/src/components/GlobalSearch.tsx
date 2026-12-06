import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search } from "lucide-react";
import { usePresence } from "../lib/usePresence";

// The palette (its data feeds and result lists) loads on first open, keeping
// it out of the app's eager bundle.
const SearchPalette = lazy(() => import("./SearchPalette").then((m) => ({ default: m.SearchPalette })));

/**
 * Global search — a command palette over the whole app (⌘K, Ctrl+K or "/").
 *
 * Opened empty, it shows what needs the owner (records to review, overdue
 * payments), what is due soon, every page, and the common actions. Typing
 * searches two kinds of source:
 *
 *   Local, instant — destinations, expense categories, business profiles and
 *   the lists above. Already in memory, so they answer on the keystroke.
 *
 *   Remote, debounced — expense and sales records, through the same
 *   /records/search the Records page uses. Local results are never held back
 *   for it.
 *
 * Modelled as a combobox inside a dialog: the input keeps focus and owns the
 * arrow keys, so you can type, arrow to a result and press Enter.
 */

export function GlobalSearch({ className = "" }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const presence = usePresence(open);

  // ---- Cmd/Ctrl+K, and "/" when not already typing ----
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const typing = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable;
      // Every <dialog> here is opened with showModal(), which puts it in the
      // browser's top layer, so the palette would open underneath it.
      if (document.querySelector("dialog[open]")) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === "/" && !typing) {
        e.preventDefault();
        setOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Focus goes back to where it was once the palette unmounts (SearchPalette),
  // because the app behind it is inert until then.
  function close() {
    setOpen(false);
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Search"
        aria-keyshortcuts="Control+K Meta+K /"
        className={`tap h-11 min-h-0 gap-2.5 rounded-xl border border-paper-200/70 bg-paper/70 text-sm text-ink-500 shadow-sm backdrop-blur transition hover:bg-paper hover:text-ink-900 max-md:w-11 md:justify-start md:pl-3 md:pr-2 ${className}`}
      >
        <Search aria-hidden className="h-[18px] w-[18px] shrink-0 text-ink-500" />
        <span className="hidden flex-1 truncate text-left md:block">Search records, categories, pages…</span>
        <kbd className="hidden rounded-md border border-paper-200 bg-paper px-1.5 py-0.5 font-sans text-xs font-semibold text-ink-500 lg:block">
          ⌘K
        </kbd>
      </button>
      {presence.mounted
        ? createPortal(
            <Suspense fallback={null}>
              <SearchPalette leaving={presence.leaving} onClose={close} />
            </Suspense>,
            document.body,
          )
        : null}
    </>
  );
}

