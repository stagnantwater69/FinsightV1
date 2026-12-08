import { formatMoney } from "./money";

/**
 * The rest of an amount flag's evidence: its usual range, the rule that fired,
 * and whether the owner's reviews made that rule stricter. Only what the
 * detector stored is said, so an older flag just says less. Same wording as
 * web's lib/findingPresentation amountFlagEvidence.
 */
export function amountFlagEvidence(meta: Record<string, unknown> | null | undefined): string[] {
  const num = (key: string) => {
    const value = meta?.[key];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  };
  const lines: string[] = [];
  const q1 = num("q1");
  const q3 = num("q3");
  if (q1 !== null && q3 !== null) lines.push(`Your usual range here is ${formatMoney(q1)} to ${formatMoney(q3)}.`);
  const z = num("zScoreThreshold");
  const fence = num("iqrFenceMultiplier");
  const floor = num("minimumDeviationFraction");
  if (z !== null && fence !== null) {
    lines.push(
      `FinSight flags an amount more than ${z} standard deviations from the average, or more than ${fence} times the usual range's width outside that range` +
        (floor !== null ? `, when it is also at least ${Math.round(floor * 100)}% away from the average.` : "."),
    );
  }
  if (meta?.stricterAfterFeedback === true) {
    lines.push("You marked recent flags here as normal, so FinSight now flags only bigger jumps in this category.");
  }
  return lines;
}
