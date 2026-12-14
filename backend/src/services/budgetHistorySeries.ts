import { utcDaysInMonth } from "../lib/dates";

type Allocation = { categoryId: number; amount: number };
type Snapshot = { revision: number; lines: Allocation[] };
const cents = (amount: number) => Math.round(amount * 100);

export function summarizeBudgetMonth(
  month: string, actual: number, estimate: number, first?: Snapshot, latest?: Snapshot,
) {
  const total = (snapshot: Snapshot) => snapshot.lines.reduce((sum, line) => sum + cents(line.amount), 0) / 100;
  return {
    month,
    original: first ? total(first) : null,
    revised: latest ? total(latest) : estimate,
    actual,
    revision: latest?.revision ?? 0,
    source: !first ? "estimated" : first.revision === 0 ? "captured" : "approved",
  } as const;
}

interface BudgetSeriesInput {
  month: string;
  today: string;
  allocations: Allocation[];
  actuals: Map<string, number>;
  openDays: Map<string, boolean> | null;
  bills: (Allocation & { dueDate: string })[];
  projection: number | null;
}

export function buildBudgetSeries(input: BudgetSeriesInput) {
  const length = utcDaysInMonth(new Date(input.month + "-01T00:00:00Z"));
  const dates = Array.from({ length }, (_, i) => input.month + "-" + String(i + 1).padStart(2, "0"));
  const open = new Set(dates.filter((d) => !input.openDays || input.openDays.get(d)));
  const remaining = new Map(input.allocations.map((line) => [line.categoryId, cents(line.amount)]));
  const due = new Map<string, number>();
  for (const bill of [...input.bills].sort((a, b) => a.dueDate.localeCompare(b.dueDate))) {
    if (!dates.includes(bill.dueDate)) continue;
    const left = remaining.get(bill.categoryId) ?? 0;
    const amount = Math.min(left, cents(bill.amount));
    remaining.set(bill.categoryId, left - amount);
    due.set(bill.dueDate, (due.get(bill.dueDate) ?? 0) + amount);
  }
  const unassigned = [...remaining.values()].reduce((sum, amount) => sum + amount, 0);
  const todayIndex = dates.indexOf(input.today);
  const future = length - todayIndex - 1;
  let elapsed = 0;
  let scheduled = 0;
  let actual = 0;
  return dates.map((date, i) => {
    if (open.has(date)) elapsed++;
    scheduled += due.get(date) ?? 0;
    // A fully closed month still needs to reconcile to its budget on the last day.
    const spread = open.size ? Math.floor(unassigned * elapsed / open.size) : i === length - 1 ? unassigned : 0;
    if (date <= input.today) actual += cents(input.actuals.get(date) ?? 0);
    const forecast = input.projection !== null && todayIndex >= 0 && future > 0 && i >= todayIndex
      ? (actual + Math.round((cents(input.projection) - actual) * (i - todayIndex) / future)) / 100
      : null;
    return { date, planned: (scheduled + spread) / 100, actual: date <= input.today ? actual / 100 : null, forecast };
  });
}
