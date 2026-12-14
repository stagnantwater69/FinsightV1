import { useState, type ReactNode } from "react";
import { Link, type LinkProps } from "react-router-dom";
import { MoreHorizontal } from "lucide-react";
import { useDismiss, useMenuKeys } from "../lib/hooks";
import { usePresence } from "../lib/usePresence";

export interface RowAction {
  label: string;
  onSelect: () => void;
  tone?: "danger";
  disabled?: boolean;
}

/** A row's secondary actions behind one "More" button, so the row keeps a single visible action. */
export function RowActionsMenu({ label, actions }: { label: string; actions: RowAction[] }) {
  const [open, setOpen] = useState(false);
  const presence = usePresence(open);
  const { ref, triggerRef } = useDismiss<HTMLDivElement>(open, () => setOpen(false));
  const onMenuKeys = useMenuKeys();
  if (actions.length === 0) return <span aria-hidden className="h-11 w-11 shrink-0" />;

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More actions for ${label}`}
        className="tap h-11 w-11 rounded-lg text-ink-500 transition hover:bg-paper-100 hover:text-ink-800"
      >
        <MoreHorizontal aria-hidden size={18} />
      </button>
      {presence.mounted ? (
        <div inert={presence.leaving} aria-hidden={presence.leaving || undefined}
          role="menu"
          aria-label={`Actions for ${label}`}
          onKeyDown={onMenuKeys}
          className={`absolute right-0 top-full z-50 mt-1 w-52 ${presence.leaving ? "animate-pop-out" : "animate-pop-down"} rounded-xl border border-paper-200 bg-paper p-1 shadow-lg`}
        >
          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              role="menuitem"
              disabled={action.disabled}
              onClick={() => {
                setOpen(false);
                action.onSelect();
              }}
              className={`flex min-h-tap w-full items-center rounded-lg px-3 text-left text-sm transition disabled:opacity-50 ${action.tone === "danger"
                ? "text-tone-danger hover:bg-tint-danger"
                : "text-ink-700 hover:bg-paper-100"}`}
            >
              {action.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const ICON_TONES = {
  brand: "bg-control text-on-control hover:bg-control-strong shadow-sm",
  danger: "border border-edge-danger bg-paper text-tone-danger hover:bg-tint-danger",
  quiet: "text-ink-500 hover:bg-paper-100 hover:text-ink-800",
} as const;

/**
 * A row's one visible action as a square icon, named by a tooltip that shows on
 * hover and on keyboard focus (a native `title` is slow and never shows on focus).
 * Pass `to` for a link, `onClick` for a button.
 */
export function RowIconButton({ icon, tip, label, tone, disabled, onClick, to, state }: {
  icon: ReactNode;
  /** The short name shown in the tooltip. */
  tip: string;
  /** The full accessible name, which says which row it acts on. */
  label: string;
  tone: keyof typeof ICON_TONES;
  disabled?: boolean;
  onClick?: () => void;
  to?: LinkProps["to"];
  state?: unknown;
}) {
  const className = `tap group relative flex h-11 w-11 shrink-0 items-center justify-center rounded-lg transition disabled:cursor-not-allowed disabled:opacity-50 ${ICON_TONES[tone]}`;
  const body = (
    <>
      {icon}
      <span aria-hidden className="pointer-events-none absolute bottom-full right-0 z-50 mb-1.5 scale-95 whitespace-nowrap rounded-lg bg-ink-900 px-2.5 py-1.5 text-xs font-medium text-paper opacity-0 shadow-md transition duration-150 group-hover:scale-100 group-hover:opacity-100 group-focus-visible:scale-100 group-focus-visible:opacity-100">
        {tip}
      </span>
    </>
  );
  return to !== undefined
    ? <Link to={to} state={state} aria-label={label} className={className}>{body}</Link>
    : <button type="button" aria-label={label} disabled={disabled} onClick={onClick} className={className}>{body}</button>;
}
