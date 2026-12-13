import { CircleAlert, CircleCheck, CircleMinus, TriangleAlert, type LucideIcon } from "lucide-react";
import type { PillTone } from "../../components/ui";
import { formatMoney } from "../../components/Money";
import { monthLabel } from "../../lib/reportingPeriod";
import type { BudgetStatus, BudgetTarget } from "../../lib/types";

export const BUDGET_STATUS: Record<BudgetStatus, { label: string; tone: PillTone }> = {
  over: { label: "Over budget", tone: "danger" },
  at_risk: { label: "Heading over", tone: "warn" },
  on_track: { label: "On track", tone: "ok" },
  no_budget: { label: "No budget", tone: "neutral" },
};

/** Icon and text colour say the same thing as the status word, so one glance is enough. */
export const BUDGET_ICON: Record<BudgetStatus, LucideIcon> = {
  over: CircleAlert,
  at_risk: TriangleAlert,
  on_track: CircleCheck,
  no_budget: CircleMinus,
};

export const BUDGET_TEXT: Record<BudgetStatus, string> = {
  over: "text-tone-danger",
  at_risk: "text-tone-accent",
  on_track: "text-tone-brand",
  no_budget: "text-ink-500",
};

/** The bar colour carries the status; nothing else on a row is coloured. */
export const BUDGET_BAR_COLOR: Record<BudgetStatus, string> = {
  over: "rgb(var(--tone-danger))",
  at_risk: "rgb(var(--tone-accent))",
  on_track: "rgb(var(--tone-brand))",
  no_budget: "rgb(var(--tone-neutral))",
};

const URGENCY: Record<BudgetStatus, number> = { over: 0, at_risk: 1, on_track: 2, no_budget: 3 };

/** Problems first; within a status the server's order (largest budget first) stays. */
export function byUrgency<T extends { status: BudgetStatus }>(lines: readonly T[]): T[] {
  return [...lines].sort((a, b) => URGENCY[a.status] - URGENCY[b.status]);
}

/** "₱1,200 left" or "₱300 over". */
export function leftText(remaining: number): string {
  return remaining < 0 ? `${formatMoney(-remaining)} over` : `${formatMoney(remaining)} left`;
}

export function basisText(basis: BudgetTarget["basis"]): string {
  if (basis.months.length === 0) return "No finished months with expenses yet";
  const n = basis.months.length;
  return `Based on ${n === 1 ? "1 month" : `${n} months`} (${basis.months.map((m) => monthLabel(m).split(" ")[0]).reverse().join(", ")})`;
}

/** The figure on a category row: what is left, what is over, a fixed bill paid in full, or spending with no budget. */
export function rowAmountText(line: { status: BudgetStatus; costBehavior: string; spent: number; remaining: number }): string {
  if (line.status === "no_budget") return line.spent > 0 ? `${formatMoney(line.spent)} spent` : "Not set";
  if (line.costBehavior === "FIXED" && line.remaining === 0 && line.spent > 0) return "Paid";
  return leftText(line.remaining);
}

/**
 * Splits the category list so the rows worth reading come first: anything
 * over, heading over or with spending this month (with or without a budget).
 * Budgeted categories with nothing spent yet, and unused ones with no budget, fold away.
 */
export function groupCategories<T extends { status: BudgetStatus; spent: number }>(lines: readonly T[]) {
  const sorted = byUrgency(lines);
  return {
    active: sorted.filter((c) => c.spent > 0 || c.status === "over" || c.status === "at_risk"),
    unspent: sorted.filter((c) => c.status === "on_track" && c.spent === 0),
    unset: sorted.filter((c) => c.status === "no_budget" && c.spent === 0),
  };
}

/** How many categories sit in each status, for the count line under the total. */
export function statusCounts(lines: readonly { status: BudgetStatus }[]) {
  const counts = { over: 0, at_risk: 0, on_track: 0 };
  for (const line of lines) if (line.status !== "no_budget") counts[line.status] += 1;
  return counts;
}

/** What is left for an everyday category, spread over the days left, rounded down so it never invites overspending. */
export function perDay(line: { costBehavior: string; remaining: number }, daysLeft: number): number | null {
  if (line.costBehavior !== "VARIABLE" || daysLeft <= 0 || line.remaining <= 0) return null;
  return Math.floor((line.remaining / daysLeft) * 100) / 100;
}

/** The same for every everyday category together: "about ₱X a day". */
export function dailyAllowance(lines: readonly { costBehavior: string; remaining: number }[], daysLeft: number): number | null {
  if (daysLeft <= 0) return null;
  const left = lines.reduce((sum, l) => sum + (l.costBehavior === "VARIABLE" && l.remaining > 0 ? l.remaining : 0), 0);
  return left > 0 ? Math.floor((left / daysLeft) * 100) / 100 : null;
}
