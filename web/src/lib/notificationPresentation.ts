import { alertKindFromType } from "../components/Alert";
import type { Notification } from "./types";

export function relativeTime(iso: string) {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

/** Where a notification without a single record goes, keyed by NOTIFICATION_TYPES. */
const TYPE_TARGETS: Record<string, { to: string; label: string }> = {
  "anomaly finding": { to: "/insights/expense-behavior/findings", label: "See findings" },
  "recurring schedule": { to: "/calendar", label: "Open calendar" },
  "budget target": { to: "/insights/budget", label: "Open budget" },
  // Alerts from the retired Recovery Target; Budget Target replaced that page.
  "recovery target": { to: "/insights/budget", label: "Open budget" },
  "weekly summary": { to: "/dashboard", label: "Open dashboard" },
};

export function notificationTarget(notification: Notification) {
  const kind = alertKindFromType(notification.type);
  if (notification.expenseRecordId) {
    const duplicate = kind === "duplicate";
    return {
      to: `/records?${duplicate ? "reviewDuplicateId" : "highlightRecordId"}=${notification.expenseRecordId}`,
      label: duplicate ? "Review duplicate" : "Review record",
    };
  }
  // Batch alerts (a CSV import's duplicates, sales duplicates) all wait in one queue.
  if (kind === "duplicate" || kind === "needs-review" || kind === "large-expense") {
    return { to: "/records/flagged", label: "Open Needs review" };
  }
  return TYPE_TARGETS[notification.type.toLowerCase()] ?? null;
}

export function dayLabel(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Earlier";
  const startOfDay = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round(
    (startOfDay(new Date()) - startOfDay(date)) / 86_400_000,
  );
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return "Earlier this week";
  if (days < 30) return "Earlier this month";
  return date.toLocaleDateString(undefined, { month: "long", year: "numeric" });
}
