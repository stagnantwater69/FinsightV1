import { formatMoney } from "./money";
import type { RecordItem } from "./types";

/** Why a record is flagged, from its own fields and the business's threshold. Mirrors web's flagReasons. */
export function flagReasonText(
  record: RecordItem,
  profile: { expectedMonthlyExpenses: number | null; largeExpenseThresholdPercent: number },
): string {
  const reasons: string[] = [];
  if (record.undeterminedCost) reasons.push("undetermined cost type");
  if (record.largeExpenseFlag) {
    // No estimate, no limit to name: the flag is from before it was cleared.
    reasons.push(profile.expectedMonthlyExpenses === null
      ? "large for your business"
      : `over your ${formatMoney(profile.expectedMonthlyExpenses * (profile.largeExpenseThresholdPercent / 100))} large-expense limit`);
  }
  if (record.duplicateStatus === "Flagged") {
    reasons.push(record.duplicateOfRecordId ? `possible duplicate of #${record.duplicateOfRecordId}` : "possible duplicate");
  }
  return reasons.length > 0 ? reasons.join(" · ") : "flagged for a second look";
}
