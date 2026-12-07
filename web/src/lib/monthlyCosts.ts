import { monthLabel } from "./reportingPeriod";
import type { MonthlyExpenseBasis } from "./types";

/** Where Monthly expenses came from, in one sentence. Same wording on mobile. */
export function monthlyCostsSource(basis: MonthlyExpenseBasis, noEstimate: boolean): string {
  if (basis.source === "previous_complete_month" && basis.sourceMonth) {
    return `Actual expenses for ${monthLabel(basis.sourceMonth)}, which you marked complete.`;
  }
  return noEstimate
    ? "Add a starting estimate, or record a full month of expenses and mark it complete."
    : "Your starting estimate, until you mark a past month of expenses complete.";
}
