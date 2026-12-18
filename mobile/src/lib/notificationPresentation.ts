import type Ionicons from "@expo/vector-icons/Ionicons";
import { alertKindFromType } from "./money";
import type { Notification } from "./types";

export type AlertItem = Notification & { importBatchId?: number | null };

export const ALERT_TYPES = [
  { value: "all", label: "All types" },
  { value: "duplicate", label: "Possible duplicates" },
  { value: "large-expense", label: "Large expenses" },
  { value: "category", label: "Missing categories" },
  { value: "anomaly", label: "Unusual expenses" },
  { value: "needs-review", label: "Other reviews" },
  { value: "import", label: "CSV imports" },
  { value: "recurring", label: "Recurring payments" },
  { value: "target", label: "Targets" },
  { value: "summary", label: "Weekly summaries" },
  { value: "info", label: "Other updates" },
] as const;

export type AlertFilter = typeof ALERT_TYPES[number]["value"];

type Presentation = {
  kind: Exclude<AlertFilter, "all">;
  title: string;
  icon: keyof typeof Ionicons.glyphMap;
};

export function presentationFor(item: AlertItem): Presentation {
  const type = item.type.trim().toLowerCase();
  const kind = alertKindFromType(type);
  if (item.importBatchId || type === "import complete" || (kind === "needs-review" && /^CSV import\b/i.test(item.message))) {
    return { kind: "import", title: kind === "needs-review" ? "CSV import needs review" : "CSV import complete", icon: "document-text-outline" };
  }
  if (type === "needs category") return { kind: "category", title: "Missing category", icon: "pricetag-outline" };
  if (type === "anomaly finding") return { kind: "anomaly", title: "Unusual expense", icon: "pulse-outline" };
  if (type === "budget target") return { kind: "target", title: "Budget target", icon: "pie-chart-outline" };
  if (type === "recovery target") return { kind: "target", title: "Recovery target", icon: "locate-outline" };
  if (type === "weekly summary") return { kind: "summary", title: "Weekly summary", icon: "bar-chart-outline" };
  if (kind === "duplicate") return { kind, title: "Possible duplicate", icon: "copy-outline" };
  if (kind === "large-expense") return { kind, title: "Large expense", icon: "warning-outline" };
  if (kind === "needs-review") return { kind, title: "Needs review", icon: "alert-circle-outline" };
  if (kind === "recurring") return { kind, title: "Recurring payment", icon: "repeat-outline" };
  const readable = type.replace(/[_-]+/g, " ");
  return { kind, title: readable ? readable.charAt(0).toUpperCase() + readable.slice(1) : "Alert", icon: "information-circle-outline" };
}

export const ACTION_LABELS = {
  importReview: "Review import",
  importRecords: "View imported records",
  history: "Open CSV history",
  categories: "Review categories",
  target: "Open recovery target",
  calendar: "Open calendar",
  dashboard: "Open dashboard",
  review: "Open expense review",
  duplicate: "Review duplicate",
  expense: "Review record",
};

export function alertDestination(item: AlertItem): keyof typeof ACTION_LABELS | null {
  const { kind } = presentationFor(item);
  if (kind === "import") {
    if (!item.importBatchId) return "history";
    return alertKindFromType(item.type) === "needs-review" ? "importReview" : "importRecords";
  }
  if (kind === "target") return "target";
  if (item.expenseRecordId != null) return kind === "duplicate" ? "duplicate" : "expense";
  if (kind === "category") return "categories";
  if (kind === "recurring") return "calendar";
  if (kind === "summary") return "dashboard";
  if (kind === "anomaly" || kind === "large-expense" || kind === "needs-review" || item.type.trim().toLowerCase() === "possible duplicate") return "review";
  return null;
}
