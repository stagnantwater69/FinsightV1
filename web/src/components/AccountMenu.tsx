import { useCallback, useEffect, useRef, useState } from "react";
import { usePresence } from "../lib/usePresence";
import { SlidingIndicator } from "./SlidingIndicator";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useNotifications } from "../context/NotificationContext";
import { useTourOptional } from "../context/TourContext";
import { THEMES, useTheme } from "../context/ThemeContext";
import { THEME_LABELS } from "../lib/appearance";
import { useDismiss } from "../lib/hooks";
import { STATUS_TEXT_COLORS } from "../lib/chartPalette";
import { api } from "../lib/api";
import { getSubscriptionSummary, SUBSCRIPTION_SCOPE } from "../lib/subscription";
import { useServerStateRefresh } from "../lib/useServerStateRefresh";
import {
  IconBell,
  IconBusiness,
  IconChevronDown,
  IconHelp,
  IconLogout,
  IconProfile,
  IconSettings,
  IconSparkle,
  IconTheme,
} from "./icons";

/** Initials for the avatar. Falls back to "?" rather than rendering empty. */
export function initials(first?: string, last?: string) {
  return `${first?.[0] ?? ""}${last?.[0] ?? ""}`.toUpperCase() || "?";
}

/**
 * The account menu, top-right.
 *
 * Includes an inline theme row as well as the dedicated switcher in the
 * topbar. That is deliberate duplication, not an oversight: the switcher is
 * discoverable for someone scanning the chrome, and the account menu is where
 * people look for a preference by habit. Both write the same context, so they
 * cannot disagree.
 *
 * Log out sits below a divider and is the only item that isn't navigation —
 * separated so it can't be hit while aiming for the item above it.
 */
export function AccountMenu() {
  const { profile: user, logout } = useAuth();
  const { unreadCount } = useNotifications();
  const { theme, setTheme } = useTheme();
  const tour = useTourOptional();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const ownerId = user?.role === "ADMIN" ? undefined : user?.id;
  const [accountPlan, setAccountPlan] = useState<{ ownerId: number; label: string | null } | null>(null);

  const loadPlan = useCallback((signal: AbortSignal) => {
    if (ownerId === undefined) return;
    getSubscriptionSummary(signal).then((summary) => {
      if (signal.aborted) return;
      const label = summary.plan === "PLUS"
        ? summary.isSimulated ? "Simulated Plus" : "Plus plan"
        : summary.plan === "FREE" ? "Free plan" : null;
      setAccountPlan({ ownerId, label });
    }, () => undefined);
  }, [ownerId]);

  useEffect(() => {
    const controller = new AbortController();
    loadPlan(controller.signal);
    return () => controller.abort();
  }, [loadPlan, pathname]);
  useServerStateRefresh([SUBSCRIPTION_SCOPE], loadPlan);
  const planLabel = accountPlan && accountPlan.ownerId === ownerId ? accountPlan.label : null;

  const [open, setOpen] = useState(false);
  const presence = usePresence(open);
  // Unread support replies, checked each time the menu opens.
  const [supportUnread, setSupportUnread] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    api.get<{ unread: number }>("/support/summary").then((res) => live && setSupportUnread(res.data.unread), () => undefined);
    return () => {
      live = false;
    };
  }, [open]);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const logoutPending = useRef(false);
  const { ref, triggerRef } = useDismiss(open, () => setOpen(false));

  const fullName = [user?.firstName, user?.lastName, user?.suffix].filter(Boolean).join(" ") || "Account";

  async function handleLogout() {
    if (logoutPending.current) return;
    logoutPending.current = true;
    setLoggingOut(true);
    setLogoutError(null);
    try {
      await logout();
      setOpen(false);
      navigate("/login");
    } catch {
      setOpen(true);
      setLogoutError(
        "FinSight couldn't log out this browser. You're still signed in here. Try again.",
      );
    } finally {
      logoutPending.current = false;
      setLoggingOut(false);
    }
  }

  const item =
    "flex min-h-tap w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-[13.5px] text-ink-700 transition hover:bg-paper-100 hover:text-ink-900";

  return (
    <div ref={ref} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={[fullName, planLabel, "Account menu"].filter(Boolean).join(", ")}
        className="tap gap-2 rounded-xl px-1.5 py-1 text-left transition hover:bg-paper-100"
      >
        <span
          aria-hidden
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-700 text-[12.5px] font-bold text-white"
        >
          {initials(user?.firstName, user?.lastName)}
        </span>
        {/* The name is hidden below `sm` — the avatar alone identifies the
            account, and the name is the first thing worth spending width on
            when width is short. */}
        <span className="hidden min-w-0 sm:block">
          <span className="block max-w-[9rem] truncate text-[13px] font-semibold leading-tight text-ink-900">
            {fullName}
          </span>
          {planLabel && <span className="block text-xs leading-tight text-ink-600">{planLabel}</span>}
        </span>
        <IconChevronDown
          className={`h-4 w-4 shrink-0 text-ink-400 transition-transform max-[359px]:hidden ${open ? "rotate-180" : ""}`}
        />
      </button>

      {presence.mounted ? (
        <div inert={presence.leaving} aria-hidden={presence.leaving || undefined}
          role="dialog"
          aria-label="Account"
          // Capped to the space between the topbar and the mobile bottom nav,
          // scrolling inside itself: on a 568px-tall phone (or any phone held
          // sideways) the full menu is taller than that space, and Log out
          // ended up hidden behind the bottom nav.
          className={`scroll-slim absolute right-0 top-full z-50 mt-2 max-h-[calc(100dvh-10.5rem-env(safe-area-inset-bottom))] w-64 max-w-[calc(100vw-1.5rem)] ${presence.leaving ? "animate-pop-out" : "animate-pop-down"} overflow-y-auto overscroll-contain rounded-2xl border border-paper-200 bg-paper p-1.5 shadow-lg lg:max-h-[calc(100dvh-5rem)]`}
        >
          {/* Identity header — confirms WHICH account, which matters as soon
              as someone has a personal and a work login. */}
          <div className="flex items-center gap-2.5 border-b border-paper-200 px-2.5 pb-2.5 pt-2">
            <span
              aria-hidden
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-700 text-sm font-bold text-white"
            >
              {initials(user?.firstName, user?.lastName)}
            </span>
            <div className="min-w-0">
              <p className="truncate text-[13px] font-semibold text-ink-900">{fullName}</p>
              {planLabel && <p className="text-xs font-medium text-ink-600">{planLabel}</p>}
              <p className="truncate text-xs text-ink-500">{user?.email}</p>
            </div>
          </div>

          <div className="pt-1.5">
            <Link to="/profile" onClick={() => setOpen(false)} className={item}>
              <IconProfile aria-hidden className="h-4 w-4 shrink-0 text-ink-400" />
              My profile
            </Link>
            <Link to="/account-settings" onClick={() => setOpen(false)} className={item}>
              <IconSettings aria-hidden className="h-4 w-4 shrink-0 text-ink-400" />
              Account settings
            </Link>
            <Link to="/settings/appearance" onClick={() => setOpen(false)} className={item}>
              <IconTheme aria-hidden className="h-4 w-4 shrink-0 text-ink-400" />
              Appearance
            </Link>
            <Link to="/notifications" onClick={() => setOpen(false)} className={item}>
              <IconBell aria-hidden className="h-4 w-4 shrink-0 text-ink-400" />
              Notifications
              {unreadCount > 0 ? (
                <span
                  className="ml-auto rounded-full px-1.5 text-[10.5px] font-bold text-white"
                  style={{ backgroundColor: STATUS_TEXT_COLORS.critical }}
                >
                  {unreadCount > 99 ? "99+" : unreadCount}
                </span>
              ) : null}
            </Link>
            <Link to="/support" onClick={() => setOpen(false)} className={item}>
              <IconHelp aria-hidden className="h-4 w-4 shrink-0 text-ink-400" />
              Report a problem
              {supportUnread > 0 ? (
                <span className="ml-auto rounded-full bg-tone-brand px-1.5 text-[10.5px] font-bold text-white">
                  {supportUnread > 99 ? "99+" : supportUnread}
                  <span className="sr-only"> new {supportUnread === 1 ? "reply" : "replies"}</span>
                </span>
              ) : null}
            </Link>
            <Link to="/business-profiles" onClick={() => setOpen(false)} className={item}>
              <IconBusiness aria-hidden className="h-4 w-4 shrink-0 text-ink-400" />
              Business profiles
            </Link>
          </div>

          {/* ---- theme, inline ---- */}
          <div className="mt-1.5 border-t border-paper-200 pt-2">
            <div className="px-2.5 pb-1.5 text-xs font-bold uppercase tracking-[0.12em] text-ink-500">
              Theme
            </div>
            <div
              role="radiogroup"
              aria-label="Theme"
              className="relative mx-1.5 mb-1 flex gap-1 rounded-xl bg-paper-100 p-1"
            >
              <SlidingIndicator activeKey={theme} className="seg-thumb rounded-lg bg-paper shadow-sm" />
              {THEMES.map((option) => (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={theme === option}
                  onClick={() => setTheme(option)}
                  className={`relative z-10 flex min-h-tap flex-1 items-center justify-center rounded-lg px-2 text-[12px] font-semibold transition ${
                    theme === option
                      ? "text-tone-brand"
                      : "text-ink-500 hover:text-ink-800"
                  }`}
                >
                  {THEME_LABELS[option].label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-1 border-t border-paper-200 pt-1.5">
            {/*
              DISABLED, NOT HIDDEN, before there is a business to tour.
              Removing the item would read as the feature having disappeared;
              this says what is missing and what to do about it. See
              TourContext's `available` for why the tour cannot usefully run
              with no business — most of what it points at is not on screen.
            */}
            {tour ? (
              <button
                type="button"
                disabled={!tour.available}
                title={tour.available ? undefined : "Add a business first — the tour walks through your dashboard."}
                onClick={() => {
                  setOpen(false);
                  // Rewind the stored state, then land on the dashboard —
                  // the tour auto-resumes there once its data has loaded.
                  tour.restart();
                  navigate("/dashboard");
                }}
                className={`${item} disabled:cursor-not-allowed disabled:opacity-45`}
              >
                <IconSparkle aria-hidden className="h-4 w-4 shrink-0 text-ink-400" />
                Restart product tour
              </button>
            ) : null}
            {logoutError ? (
              <p role="alert" className="mx-2.5 my-1.5 text-xs leading-relaxed text-tone-danger">
                {logoutError}
              </p>
            ) : null}
            <button
              type="button"
              disabled={loggingOut}
              onClick={() => void handleLogout()}
              className={`${item} disabled:cursor-not-allowed disabled:opacity-60`}
            >
              <IconLogout aria-hidden className="h-4 w-4 shrink-0 text-ink-400" />
              {loggingOut ? "Logging out…" : "Log out"}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
