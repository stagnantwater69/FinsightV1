import { Link } from "react-router-dom";
import {
  IconAlertTriangle,
  IconArrowRight,
  IconBell,
  IconCheck,
  IconDuplicate,
  IconCalendar,
  IconCsvFile,
  IconExpense,
  IconInsights,
  IconTag,
} from "./icons";
import { ChartNoAxesColumn, Target } from "lucide-react";
import {
  notificationIdentity,
  notificationGroup,
  notificationTarget,
  relativeTime,
} from "../lib/notificationPresentation";
import type { Notification } from "../lib/types";
import { formatCalendarDate } from "../lib/dates";

/** Stored messages carry ISO dates ("2026-10-16"); owners read "Oct 16, 2026". */
export const readableMessage = (message: string) =>
  message.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (key) => formatCalendarDate(key));

const ICONS = {
  duplicate: IconDuplicate,
  "needs-review": IconAlertTriangle,
  "large-expense": IconExpense,
  recurring: IconCalendar,
  category: IconTag,
  anomaly: IconInsights,
  import: IconCsvFile,
  summary: ChartNoAxesColumn,
  target: Target,
  info: IconBell,
};

export function NotificationItem({
  notification,
  onMarkRead,
  onNavigate,
  compact = false,
}: {
  notification: Notification;
  onMarkRead: (id: number) => void;
  onNavigate?: () => void;
  compact?: boolean;
}) {
  const identity = notificationIdentity(notification);
  const Icon = ICONS[identity.type];
  const attention = notificationGroup(notification.type) === "Needs attention";
  const target = notificationTarget(notification);
  const unread = !notification.readStatus;
  return (
    <article
      className={`group relative flex gap-3 ${compact ? "px-4 py-3.5" : "px-4 py-4 sm:px-6"} transition-colors ${target ? "hover:bg-paper-100" : ""}`}
    >
      <span className={`relative mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center ${attention ? "text-tone-accent" : "text-ink-500"}`}>
        <Icon aria-hidden className="h-[18px] w-[18px]" />
        {unread ? (
          <span
            aria-hidden
            className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-brand-600 ring-2 ring-paper"
          />
        ) : null}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <h3
            className={`text-sm ${compact ? "min-w-0 truncate" : "break-words [overflow-wrap:anywhere]"} ${unread ? "font-bold text-ink-900" : "font-semibold text-ink-700"}`}
          >
            {identity.label}{" "}
            <span className="sr-only">{unread ? "(unread)" : "(read)"}</span>
          </h3>
          <time
            dateTime={notification.dateCreated}
            className="shrink-0 text-xs text-ink-500"
          >
            {relativeTime(notification.dateCreated)}
          </time>
        </div>
        <p
          className={`mt-1 max-w-[70ch] break-words text-sm leading-relaxed [overflow-wrap:anywhere] ${compact ? "line-clamp-2 min-h-[3.25em]" : ""} ${unread ? "text-ink-700" : "text-ink-500"}`}
        >
          {readableMessage(notification.message)}
        </p>
        {compact || target || unread ? (
          <div className={`mt-2 flex flex-wrap items-center gap-x-4 ${compact ? "min-h-4" : ""}`}>
            {target ? (
              <Link
                to={target.to}
                onClick={() => {
                  if (unread) onMarkRead(notification.id);
                  onNavigate?.();
                }}
                // after: stretches the link over the whole row, so a click anywhere opens it.
                className="tap-inline inline-flex items-center gap-1 text-xs font-semibold text-tone-brand after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-focus"
              >
                {target.label}
                <IconArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                <span className="sr-only">: {notification.message}</span>
              </Link>
            ) : null}
            {unread ? (
              <button
                type="button"
                onClick={() => onMarkRead(notification.id)}
                // Above the row link; shown on hover or keyboard focus where a pointer can hover, always on touch.
                className="tap-inline relative z-10 text-xs font-medium text-ink-500 transition hover:text-ink-900 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:focus-visible:opacity-100 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100"
              >
                Mark read
                <span className="sr-only">: {notification.message}</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}

export function NotificationEmpty({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="px-6 py-10 text-center">
      <span className="mx-auto mb-4 flex h-11 w-11 items-center justify-center text-ink-500">
        <IconCheck />
      </span>
      <h2 className="text-sm font-semibold text-ink-900">{title}</h2>
      <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-ink-500">
        {children}
      </p>
    </div>
  );
}
