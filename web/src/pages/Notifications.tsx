import { useEffect, useMemo, useState } from "react";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { useNotifications } from "../context/NotificationContext";
import { Button } from "../components/Button";
import { NotificationTypeFilter } from "../components/NotificationTypeFilter";
import {
  NotificationEmpty,
  NotificationItem,
} from "../components/NotificationItem";
import { PageHead } from "../components/ui";
import { dayLabel, notificationGroup, notificationIdentity, type NotificationType } from "../lib/notificationPresentation";

type FilterKey = "all" | "unread";

export function Notifications() {
  const { selected } = useBusinessProfiles();
  const {
    notifications,
    unreadCount,
    loading,
    error,
    markRead,
    markAllRead,
    refresh,
    allLoaded,
    moreAvailable,
    moreUnread,
    loadOlder,
    loadingOlder,
    olderError,
  } = useNotifications();
  const [filter, setFilter] = useState<FilterKey>("all");
  const [type, setType] = useState<NotificationType | "">("");
  const byStatus = useMemo(
    () =>
      filter === "unread"
        ? notifications.filter((item) => !item.readStatus)
        : notifications.slice(0, allLoaded),
    [notifications, filter, allLoaded],
  );
  const visible = useMemo(
    () => type ? byStatus.filter(item => notificationIdentity(item).type === type) : byStatus,
    [byStatus, type],
  );
  const unreadOnly = filter === "unread";
  const hasMore = unreadOnly ? moreUnread : moreAvailable;
  const missingUnread = unreadOnly && unreadCount > 0 && byStatus.length === 0;
  const needUnreadPage = missingUnread && moreUnread;
  const empty = !visible.length && !error && !olderError && !missingUnread;
  useEffect(() => {
    if (needUnreadPage && !loading && !loadingOlder && !olderError && !error) void loadOlder(true);
  }, [needUnreadPage, loading, loadingOlder, olderError, error, loadOlder]);
  const groups = useMemo(() => {
    const result = {
      "Needs attention": new Map<string, typeof visible>(),
      Reminders: new Map<string, typeof visible>(),
      Updates: new Map<string, typeof visible>(),
    };
    for (const item of visible) {
      const label = dayLabel(item.dateCreated);
      const group = result[notificationGroup(item.type)];
      const day = group.get(label);
      if (day) day.push(item);
      else group.set(label, [item]);
    }
    return Object.entries(result).filter(([, days]) => days.size);
  }, [visible]);

  return (
    <div>
      <PageHead
        title="Notifications"
        subtitle={
          selected ? (
            <span className="block break-words [overflow-wrap:anywhere]">
              Updates and record alerts for{" "}
              <span className="font-medium text-ink-700">{selected.name}</span>.
            </span>
          ) : (
            "Updates and record alerts from FinSight."
          )
        }
      />
      <div className="card rounded-2xl bg-paper">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-paper-200 px-3 py-2 sm:px-5">
          <div
            role="group"
            aria-label="Filter notifications"
            className="flex flex-wrap gap-1"
          >
            {(
              [
                {
                  key: "all",
                  label: "All",
                },
                {
                  key: "unread",
                  label: `Unread${unreadCount ? ` (${unreadCount})` : ""}`,
                },
              ] as const
            ).map((option) => (
              <button
                key={option.key}
                type="button"
                aria-pressed={filter === option.key}
                onClick={() => setFilter(option.key)}
                className={`flex min-h-tap items-center whitespace-nowrap border-b-2 px-3 py-1 text-sm font-semibold transition ${filter === option.key ? "border-control text-ink-900" : "border-transparent text-ink-600 hover:text-tone-brand"}`}
              >
                {option.label}
              </button>
            ))}
          </div>
          <NotificationTypeFilter
            businessProfileId={selected?.id}
            value={type}
            onChange={setType}
            items={byStatus}
            hasMore={hasMore}
            unreadOnly={unreadOnly}
            disabled={loading || !!error}
          />
          {type ? (
            <Button variant="ghost" size="sm" className="ml-auto text-tone-brand" onClick={() => setType("")}>
              Clear type filter
            </Button>
          ) : unreadCount > 0 && !loading ? (
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto text-tone-brand"
              onClick={() => void markAllRead()}
            >
              Mark all as read
            </Button>
          ) : null}
        </div>
        {error ? (
          <div
            role="alert"
            className="m-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-tint-danger px-4 py-3 text-sm text-tone-danger sm:mx-6"
          >
            <p>{error}</p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void refresh()}
            >
              Try again
            </Button>
          </div>
        ) : null}
        {loading ? (
          <div className="space-y-3 p-4 sm:p-6" aria-busy="true" role="status">
            <span className="sr-only">Loading notifications…</span>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="skeleton h-24 rounded-xl" aria-hidden />
            ))}
          </div>
        ) : type && empty ? (
          <div role="status" className="px-5 py-9 text-center">
            <h2 className="text-sm font-semibold text-ink-900">
              {hasMore ? "No matches in loaded notifications" : unreadOnly ? "No unread notifications of this type" : "No notifications of this type"}
            </h2>
            <p className="mt-1 text-sm text-ink-600">
              {hasMore ? "Load older notifications to keep looking." : "Choose another type or clear the filter."}
            </p>
          </div>
        ) : empty && !hasMore ? (
          <NotificationEmpty
            title={
              filter === "unread"
                ? "Nothing unread"
                : "Nothing needs your attention"
            }
          >
            {filter === "unread"
              ? "Switch to All to see earlier alerts."
              : "Duplicates, large expenses and finished imports appear here."}
          </NotificationEmpty>
        ) : (
          <div>
            {groups.map(([label, days]) => (
              <section key={label} aria-label={label} className="border-b border-paper-200 last:border-0">
                <h2 className="px-4 pt-5 text-base font-bold text-ink-900 sm:px-6">
                  {label}
                </h2>
                {Array.from(days, ([day, items]) => (
                  <div key={day}>
                    <p className="px-4 pt-2 text-xs font-semibold text-ink-500 sm:px-6">{day}</p>
                    <ul className="divide-y divide-paper-200">
                      {items.map((item) => (
                        <li key={item.id}>
                          <NotificationItem notification={item} onMarkRead={markRead} />
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </section>
            ))}
          </div>
        )}
        {!loading && hasMore ? (
          <div className="flex flex-wrap items-center justify-center gap-2 border-t border-paper-200 p-4">
            {olderError ? <p role="alert" className="text-sm text-tone-danger">{olderError}</p> : null}
            <Button variant="secondary" size="sm" disabled={loadingOlder} onClick={() => void loadOlder(unreadOnly)}>
              {loadingOlder ? "Loading notifications…" : olderError ? "Retry older notifications" : "Load older notifications"}
            </Button>
          </div>
        ) : null}
        {!loading && missingUnread && !hasMore && !error ? (
          <div className="p-4 text-center text-sm text-ink-700">
            <p>Refresh to see your unread notifications.</p>
            <Button size="sm" variant="secondary" className="mt-2" onClick={() => void refresh()}>Refresh</Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
