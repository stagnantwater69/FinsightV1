import { useEffect, useId, useMemo, useState } from "react";
import { api } from "../lib/api";
import { useDismiss, useMenuKeys } from "../lib/hooks";
import {
  identifyNotificationType, notificationIdentity, NOTIFICATION_TYPES, type NotificationType,
} from "../lib/notificationPresentation";
import type { Notification } from "../lib/types";
import { IconCheck, IconChevronDown } from "./icons";

type Filter = NotificationType | "";
type Totals = { type: string; linkedImport: boolean; csvPrefix: boolean; total: number; unread: number };
type Props = {
  businessProfileId?: number;
  value: Filter;
  onChange: (value: Filter) => void;
  items: Notification[];
  hasMore: boolean;
  unreadOnly: boolean;
  disabled: boolean;
};

function rankedOptions(items: Notification[], totals: Totals[] | undefined, unreadOnly: boolean) {
  const counts = new Map<NotificationType, number>();
  let total = 0;
  function add(type: NotificationType, count: number) {
    counts.set(type, (counts.get(type) ?? 0) + count);
    total += count;
  }
  if (totals) {
    for (const row of totals) {
      const { type } = identifyNotificationType(row.type, row.linkedImport, row.csvPrefix);
      add(type, unreadOnly ? row.unread : row.total);
    }
  } else {
    for (const item of items) add(notificationIdentity(item).type, 1);
  }
  const options = (Object.keys(NOTIFICATION_TYPES) as NotificationType[])
    .map(key => ({ key, label: NOTIFICATION_TYPES[key], count: counts.get(key) ?? 0 }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  return [{ key: "" as const, label: "All types", count: total }, ...options];
}

export function NotificationTypeFilter({ businessProfileId, value, onChange, items, hasMore, unreadOnly, disabled }: Props) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const { ref, triggerRef } = useDismiss(open, () => setOpen(false));
  const onMenuKeys = useMenuKeys("[role='menuitemradio']");
  // A refresh, read action or change of tab replaces the list and invalidates its totals.
  const [snapshot, setSnapshot] = useState<{ items: Notification[]; profile: number; rows: Totals[] | null }>();
  const rows = snapshot && snapshot.profile === businessProfileId && snapshot.items === items ? snapshot.rows : undefined;
  const needsTotals = !!hasMore && !!businessProfileId;
  const pending = needsTotals && rows === undefined;
  useEffect(() => {
    if (!open || !pending || !businessProfileId) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api.get<Totals[]>("/notifications/type-counts", { params: { businessProfileId }, signal })
      .then(({ data }) => {
        if (!signal.aborted) setSnapshot({ items, profile: businessProfileId, rows: data });
      })
      .catch(() => {
        if (!signal.aborted) setSnapshot({ items, profile: businessProfileId, rows: null });
      });
    return () => controller.abort();
  }, [open, pending, businessProfileId, items]);

  const options = useMemo(
    () => open ? rankedOptions(items, needsTotals && rows ? rows : undefined, unreadOnly) : [],
    [open, items, needsTotals, rows, unreadOnly],
  );
  function openMenu() {
    if (rows === null) setSnapshot(undefined);
    setOpen(true);
  }
  useEffect(() => {
    if (open) ref.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  }, [open, ref]);

  return (
    <div ref={ref} className="relative order-last w-full min-w-0 sm:order-none sm:w-auto"
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Notification type, ${value ? NOTIFICATION_TYPES[value] : "All types"}`}
        aria-haspopup="menu"
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => open ? setOpen(false) : openMenu()}
        onKeyDown={event => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            openMenu();
          }
        }}
        className="flex min-h-tap max-w-full items-center gap-2 rounded-lg px-3 text-left text-sm font-semibold text-ink-600 transition hover:bg-paper-100 hover:text-ink-900 aria-expanded:bg-paper-100 aria-expanded:text-ink-900 focus-visible:ring-1 disabled:opacity-60"
      >
        <span className="truncate">{value ? NOTIFICATION_TYPES[value] : "All types"}</span>
        <IconChevronDown aria-hidden className={`h-4 w-4 shrink-0 text-ink-500 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label="Notification type"
          aria-busy={pending}
          onKeyDown={onMenuKeys}
          className="absolute left-0 top-full z-50 mt-1 max-h-[min(32rem,60dvh)] w-full overflow-y-auto overscroll-contain rounded-xl border border-paper-200 bg-paper p-1 shadow-lg sm:w-80"
        >
          {needsTotals && rows === null && (
            <p role="status" className="px-3 py-2 text-xs text-ink-600">Counts cover loaded notifications only.</p>
          )}
          {options.map(({ key, label, count }) => (
            <button
              key={key}
              type="button"
              role="menuitemradio"
              aria-label={pending ? label : `${label} ${count}`}
              aria-checked={value === key}
              tabIndex={-1}
              onClick={() => {
                onChange(key);
                setOpen(false);
                triggerRef.current?.focus();
              }}
              className={`flex min-h-tap w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-paper-100 focus-visible:bg-paper-100 focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-control sm:min-h-9 ${value === key ? "font-semibold text-tone-brand" : "text-ink-700"} ${key ? "" : "mb-1 border-b border-paper-200"}`}
            >
              <span className="flex-1">{label}</span>
              {value === key && <IconCheck aria-hidden className="h-4 w-4 shrink-0" />}
              <span className="min-w-6 text-right text-xs font-semibold tabular-nums text-ink-600">{pending ? "…" : count}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
