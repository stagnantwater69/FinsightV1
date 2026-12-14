import { formatPhpAmount } from "./money";

export interface BudgetAlertPreferences {
  thresholds: number[];
  forecast: boolean;
  bills: boolean;
  categories: boolean;
}

interface Amounts {
  budget: number;
  spent: number;
  projected: number;
}

export interface AlertSnapshot {
  total: Amounts;
  categories: (Amounts & { categoryId: number; name: string })[];
  availability: { status: string; billCoverage: string; billsTotal: number } | null;
  daysElapsed: number;
  daysInMonth: number;
}

interface AlertCandidate {
  scope: string;
  rule: string;
  message: string | null;
}

const cents = (value: number) => Math.round(value * 100);

export function budgetAlertCandidates(snapshot: AlertSnapshot, preferences: BudgetAlertPreferences): AlertCandidate[] {
  const result: AlertCandidate[] = [];
  const { availability, total } = snapshot;
  const forecastReady = preferences.forecast && availability?.status === "ready" &&
    snapshot.daysElapsed > 0 && snapshot.daysElapsed < snapshot.daysInMonth;

  function examine(scope: string, subject: string, amounts: Amounts) {
    const budget = cents(amounts.budget);
    if (budget <= 0) return;
    const spent = cents(amounts.spent);
    const reached = preferences.thresholds.filter(pct => spent * 100 >= budget * pct);
    const highest = Math.max(...reached);
    for (const pct of reached) {
      // Claim lower thresholds silently so a later correction cannot trigger them.
      result.push({
        scope,
        rule: `usage:${pct}`,
        message: pct === highest
          ? `${subject} reached the ${pct}% alert. You’ve spent ${formatPhpAmount(amounts.spent)} of ${formatPhpAmount(amounts.budget)}.`
          : null,
      });
    }
    if (forecastReady && spent < budget && cents(amounts.projected) > budget) {
      result.push({
        scope, rule: "forecast",
        message: `${subject} could go over budget by ${formatPhpAmount(amounts.projected - amounts.budget)} this month.`,
      });
    }
  }

  examine("total", "Your business", total);
  if (preferences.categories) {
    for (const line of snapshot.categories) examine(`category:${line.categoryId}`, line.name.slice(0, 100), line);
  }
  if (preferences.bills && availability?.status === "ready" && availability.billCoverage === "included" &&
      total.budget > 0 && availability.billsTotal > 0) {
    const gap = cents(availability.billsTotal) - Math.max(0, cents(total.budget) - cents(total.spent));
    if (gap > 0) {
      result.push({
        scope: "total", rule: "bills",
        message: `Upcoming bills exceed your remaining monthly budget by ${formatPhpAmount(gap / 100)}.`,
      });
    }
  }
  return result;
}
