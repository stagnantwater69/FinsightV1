import { alertKindFromType } from "../components/Alert";
import type { Notification } from "./types";

export const NOTIFICATION_TYPES = {
  duplicate: "Possible duplicates",
  "large-expense": "Large expenses",
  category: "Missing categories",
  anomaly: "Unusual expenses",
  "needs-review": "Other reviews",
  import: "CSV imports",
  recurring: "Recurring payments",
  target: "Budget and recovery targets",
  summary: "Weekly summaries",
  info: "Other updates",
};

export type NotificationType = keyof typeof NOTIFICATION_TYPES;

export function notificationIdentity(item: Notification & { importBatchId?: number | null }) {
  return identifyNotificationType(item.type, Boolean(item.importBatchId), /^CSV import\b/i.test(item.message));
}

export function identifyNotificationType(rawType: string, linkedImport: boolean, csvPrefix: boolean): {
  type: NotificationType;
  label: string;
} {
  const type = rawType.trim().toLowerCase();
  const kind = alertKindFromType(type);
  // Older batch reviews predate the import link and only identify the CSV in the message.
  if (linkedImport || type === "import complete" || (kind === "needs-review" && csvPrefix)) {
    return { type: "import", label: kind === "needs-review" ? "CSV import needs review" : "CSV import complete" };
  }
  if (type === "needs category") return { type: "category", label: "Missing category" };
  if (type === "anomaly finding") return { type: "anomaly", label: "Unusual expense" };
  if (type === "weekly summary") return { type: "summary", label: "Weekly summary" };
  if (type === "budget target") return { type: "target", label: "Budget target" };
  if (type === "recovery target") return { type: "target", label: "Recovery target" };
  if (kind === "duplicate") return { type: kind, label: "Possible duplicate" };
  if (kind === "large-expense") return { type: kind, label: "Large expense" };
  if (kind === "recurring") return { type: kind, label: "Recurring payment" };
  if (kind === "needs-review") return { type: kind, label: "Needs review" };
  return { type: "info", label: rawType.trim() || "Update" };
}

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
  "budget target": { to: "/insights/recovery", label: "Open recovery target" },
  "recovery target": { to: "/insights/recovery", label: "Open recovery target" },
  "weekly summary": { to: "/dashboard", label: "Open dashboard" },
};

export function notificationTarget(notification: Notification & { importBatchId?: number | null }) {
  const kind = alertKindFromType(notification.type);
  if (notification.importBatchId) {
    return { to: `/records?source=CSV_UPLOAD&importBatchId=${notification.importBatchId}`, label: "View import" };
  }
  if (notification.type.toLowerCase() === "needs category") {
    const record = notification.expenseRecordId ? `&highlightRecordId=${notification.expenseRecordId}` : "";
    return { to: `/records?type=expense&categoryStatus=undetermined${record}`, label: "Review categories" };
  }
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

export function notificationGroup(type: string) {
  const kind = alertKindFromType(type);
  if (kind === "recurring") return "Reminders";
  if (kind !== "info" || ["anomaly finding", "needs category"].includes(type.toLowerCase())) return "Needs attention";
  return "Updates";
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
