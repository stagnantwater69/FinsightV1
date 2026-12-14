import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { Link } from "react-router-dom";

/**
 * Buttons, with the accent rule and the 44px tap floor built in.
 *
 * Variants:
 *   primary  — dark teal control fill + fixed white `on-control` ink. Save,
 *              submit, confirm, retry. The ink is a FIXED token, not `ink-900`:
 *              the ink scale inverts in Dark, and a fixed fill needs a fixed
 *              foreground (it shipped once at 1.87:1).
 *   brand    — the same dark teal fill, with a lighter weight, for everyday
 *              affirmative actions and primary navigation.
 *   secondary— outlined. Neutral alternatives.
 *   ghost    — text only. Tertiary / dismissive.
 *   danger   — outlined red. Destructive-ish (archive), never a plain fill,
 *              so it can't be mistaken for the primary path.
 */
type Variant = "primary" | "brand" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md" | "lg";

const VARIANTS: Record<Variant, string> = {
  primary:
    "bg-control text-on-control font-semibold hover:bg-control-strong active:bg-control-strong shadow-sm disabled:bg-paper-200 disabled:text-ink-500 disabled:shadow-none",
  brand: "bg-control text-on-control font-semibold hover:bg-control-strong active:bg-control-strong",
  secondary: "border border-paper-200 bg-paper text-ink-800 font-semibold shadow-sm hover:border-ink-400 hover:bg-paper-50 active:bg-paper-200",
  ghost: "text-ink-600 font-semibold hover:text-ink-800 hover:bg-paper-100",
  danger: "border border-edge-danger bg-paper text-tone-danger font-medium hover:bg-tint-danger",
};

// Every size clears 44px of height. `sm` uses padding to get there rather than
// a smaller box, so a visually compact button is still comfortably tappable.
const SIZES: Record<Size, string> = {
  sm: "min-h-tap px-3 py-2 text-[13px]",
  md: "min-h-tap px-4 py-2.5 text-sm",
  lg: "min-h-tap px-5 py-3 text-base",
};

// The press scale confirms a click registered before the request returns.
// `:not(:disabled)` rather than `enabled:` so ButtonLink's <a> gets it too.
const BASE =
  "inline-flex items-center justify-center gap-2 max-w-full rounded-[10px] text-center leading-5 transition duration-150 motion-safe:[&:active:not(:disabled)]:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60";

/** Exported so a rare non-`<button>`/non-`<Link>` element (an in-page `<a href="#…">`
 *  scroll anchor) can still
 *  match this exact visual language instead of hand-rolling a near-duplicate class list. */
export function classesFor(variant: Variant, size: Size, fullWidth: boolean, className: string) {
  return [BASE, VARIANTS[variant], SIZES[size], fullWidth ? "w-full" : "", className].filter(Boolean).join(" ");
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  fullWidth?: boolean;
  children: ReactNode;
  /**
   * Forwarded to the underlying <button>, for the callers that have to move
   * focus onto it — the confirmation dialog focuses Cancel on open. React 19
   * takes `ref` as an ordinary prop, so this needs no forwardRef wrapper.
   */
  ref?: Ref<HTMLButtonElement>;
}

export function Button({
  variant = "brand",
  size = "md",
  fullWidth = false,
  className = "",
  children,
  ref,
  ...rest
}: ButtonProps) {
  return (
    <button ref={ref} className={classesFor(variant, size, fullWidth, className)} {...rest}>
      {children}
    </button>
  );
}

/** Same visual language for router links, so a link CTA matches a button CTA. */
export function ButtonLink({
  to,
  state,
  variant = "brand",
  size = "md",
  fullWidth = false,
  className = "",
  children,
}: {
  to: string;
  /** Router state to carry across, e.g. the setup wizard's `fromOnboarding`. */
  state?: unknown;
  variant?: Variant;
  size?: Size;
  fullWidth?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link to={to} state={state} className={classesFor(variant, size, fullWidth, className)}>
      {children}
    </Link>
  );
}
