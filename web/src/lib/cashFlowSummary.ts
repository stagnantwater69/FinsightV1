import { roundMoneyToCentavos } from "./money";
import type { CashflowGranularity, CashflowPoint } from "./types";

const DAY_MS = 86_400_000;

export interface CashFlowSummary {
  totalIn: number;
  totalOut: number;
  net: number;
  /** Share of money in that was kept, when anything came in. */
  keptPercent: number | null;
  /** The latest known cash on hand, with the first one in the window. */
  balance: { first: number; firstDate: string; last: number } | null;
  /** Days the cash on hand lasts at this window's pace; only when cash is shrinking. */
  daysLeft: number | null;
}

/** The figures behind the section, from the cash flow points alone. */
export function cashFlowSummary(points: CashflowPoint[], granularity: CashflowGranularity, today: string): CashFlowSummary {
  const totalIn = roundMoneyToCentavos(points.reduce((s, p) => s + p.sales, 0));
  const totalOut = roundMoneyToCentavos(points.reduce((s, p) => s + p.expenses, 0));
  const net = roundMoneyToCentavos(totalIn - totalOut);
  const known = points.filter((p): p is CashflowPoint & { balance: number } => typeof p.balance === "number");
  const balance = known.length > 0
    ? { first: known[0]!.balance, firstDate: known[0]!.date, last: known[known.length - 1]!.balance }
    : null;
  let daysLeft: number | null = null;
  if (net < 0 && balance && balance.last > 0 && points.length > 0) {
    // A monthly window runs from its first month's first day to today.
    const windowDays = granularity === "daily"
      ? points.length
      : Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${points[0]!.date}-01T00:00:00Z`)) / DAY_MS) + 1;
    daysLeft = Math.floor(balance.last / (-net / windowDays));
  }
  return {
    totalIn,
    totalOut,
    net,
    keptPercent: totalIn > 0 && net >= 0 ? Math.round((net / totalIn) * 100) : null,
    balance,
    daysLeft,
  };
}
