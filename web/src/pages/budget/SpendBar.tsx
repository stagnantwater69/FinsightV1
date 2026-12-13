import type { BudgetStatus } from "../../lib/types";
import { BUDGET_BAR_COLOR } from "./budgetUi";

/**
 * Spent (solid) against the budget (dark tick), with the month-end pace as a
 * faded extension of the same colour: where the owner ends up if nothing
 * changes. The tick only shows once spending or pace runs past the budget;
 * before that the end of the track is the budget.
 */
export function SpendBar({ spent, budget, projected, status, label, size = "md" }: {
  spent: number;
  budget: number;
  projected?: number;
  status: BudgetStatus;
  label: string;
  size?: "md" | "lg";
}) {
  const scale = Math.max(budget, spent, projected ?? 0, 1);
  const pct = (v: number) => `${Math.min(100, (v / scale) * 100)}%`;
  const color = BUDGET_BAR_COLOR[status];
  const height = size === "lg" ? "h-4" : "h-2.5";
  return (
    <div role="img" aria-label={label} className={`relative ${height} rounded-full bg-paper-200`}>
      {projected !== undefined && projected > spent ? (
        <div className="absolute inset-y-0 left-0 rounded-full opacity-30" style={{ width: pct(projected), backgroundColor: color }} />
      ) : null}
      <div className="relative h-full rounded-full" style={{ width: spent > 0 ? `max(${pct(spent)}, 6px)` : 0, backgroundColor: color }} />
      {budget > 0 && budget < scale ? (
        <span aria-hidden className={`absolute ${size === "lg" ? "-top-1.5 h-7" : "-top-1 h-[18px]"} w-0.5 -translate-x-1/2 rounded-full bg-ink-900`} style={{ left: pct(budget) }} />
      ) : null}
    </div>
  );
}
