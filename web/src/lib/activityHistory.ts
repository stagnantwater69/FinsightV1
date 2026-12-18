import { formatMoney } from "../components/Money";

/** GET /activity-history and /activity-history/records/:kind/:id. */
export interface ActivityChange {
  field: "date" | "amount" | "description" | "vendor" | "category" | "costType" | "desiredProfit" | "operatingDays";
  from: string | null;
  to: string | null;
}

export interface ActivityItem {
  id: number;
  action: string;
  entityType: "EXPENSE" | "SALE" | "CSV_IMPORT" | "FUND" | "SALES_TARGET";
  entityId: number;
  source: "MANUAL_ENTRY" | "RECEIPT_SCAN" | "CSV_UPLOAD" | null;
  label: string;
  amount: number | null;
  details: {
    date?: string;
    vendor?: string;
    category?: string;
    reason?: "receipt_deleted" | "duplicate_discarded";
    changes?: ActivityChange[];
    expenses?: number;
    sales?: number;
    flagged?: number;
    skipped?: number;
    deleted?: number;
    kept?: number;
  } | null;
  createdAt: string;
}

const VERB: Record<string, string> = { CREATED: "Added", UPDATED: "Edited", DELETED: "Deleted", RESTORED: "Restored" };

export function activityTitle(item: ActivityItem): string {
  if (item.action === "SALES_TARGET_CREATED") return "Added sales target";
  if (item.action === "SALES_TARGET_UPDATED") return "Edited sales target";
  if (item.action === "SALES_TARGET_DELETED") return "Removed sales target";
  if (item.action === "FUNDS_ADDED") return "Added funds";
  if (item.action === "CSV_IMPORTED") return "Imported CSV";
  if (item.action === "CSV_IMPORT_UNDONE") return "Undid CSV import";
  const verb = VERB[item.action.split("_").pop() ?? ""] ?? "Changed";
  return `${verb} ${item.entityType === "SALE" ? "sale" : "expense"}`;
}

/** What kind of change, for the icon and colour. */
export function activityKind(item: ActivityItem): "added" | "edited" | "deleted" | "restored" | "imported" | "undone" {
  if (item.action === "CSV_IMPORTED") return "imported";
  if (item.action === "CSV_IMPORT_UNDONE") return "undone";
  if (item.action.endsWith("_UPDATED")) return "edited";
  if (item.action.endsWith("_DELETED")) return "deleted";
  if (item.action.endsWith("_RESTORED")) return "restored";
  return "added";
}

const SOURCE: Record<string, string> = { MANUAL_ENTRY: "Added by hand", RECEIPT_SCAN: "From a receipt scan", CSV_UPLOAD: "From a CSV import" };

export function activitySource(item: ActivityItem): string | null {
  if (item.details?.reason === "receipt_deleted") return "Removed with its receipt";
  if (item.details?.reason === "duplicate_discarded") return "Discarded as a duplicate";
  return item.source ? SOURCE[item.source] ?? null : null;
}

const FIELD: Record<ActivityChange["field"], string> = { date: "Date", amount: "Amount", description: "Description", vendor: "Vendor", category: "Category", costType: "Cost type", desiredProfit: "Desired profit", operatingDays: "Operating days" };

export function changeLabel(change: ActivityChange): string {
  return FIELD[change.field];
}

export function changeValue(change: ActivityChange, side: "from" | "to"): string {
  const value = change[side];
  if (value === null || value === "") return "—";
  return change.field === "amount" || change.field === "desiredProfit" ? formatMoney(Number(value)) : value;
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The one-line figure under an entry: an amount, an amount change, or import counts. */
export function activitySummary(item: ActivityItem): string | null {
  const details = item.details ?? {};
  if (item.action === "CSV_IMPORTED") {
    const parts = [plural(details.expenses ?? 0, "expense"), plural(details.sales ?? 0, "sale")];
    if (details.flagged) parts.push(`${details.flagged} possible duplicate${details.flagged === 1 ? "" : "s"}`);
    if (details.skipped) parts.push(`${plural(details.skipped, "row")} skipped`);
    return parts.join(" · ");
  }
  if (item.action === "CSV_IMPORT_UNDONE") {
    const removed = `${plural(details.deleted ?? 0, "record")} removed`;
    return details.kept ? `${removed} · ${details.kept} edited kept` : removed;
  }
  const amountChange = details.changes?.find((change) => change.field === "amount" || change.field === "desiredProfit");
  if (amountChange) return `${changeValue(amountChange, "from")} → ${changeValue(amountChange, "to")}`;
  return item.amount === null ? null : formatMoney(item.amount);
}
