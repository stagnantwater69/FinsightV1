import { monthLabel } from "./reportingPeriod";
import type { MonthlyExpenseBasis } from "./types";

/** Where Monthly expenses came from, in one sentence. Same wording on mobile. */
export function monthlyCostsSource(basis: MonthlyExpenseBasis, noEstimate: boolean): string {
  if (basis.source === "previous_complete_month" && basis.sourceMonth) {
    return `Actual expenses for ${monthLabel(basis.sourceMonth)}, which you marked complete.`;
  }
  return noEstimate
    ? "Record a full month of expenses and mark it complete to set your monthly expense basis."
    : "Your starting estimate, until you mark a past month of expenses complete.";
}
