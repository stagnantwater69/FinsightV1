/**
 * Detector reasons, in the owner's language.
 *
 * The amount-outlier detector writes its reasons for auditability —
 * "Detected by iqr", "The category baseline average is 347.33" — and those
 * strings are stored as written. Shown verbatim they told an owner nothing
 * ("iqr"?), and Ask FinSight repeated them back word for word.
 *
 * Translated on the way OUT, never rewritten in the database: stored rows keep
 * the detector's exact wording for the audit trail, and every finding already
 * stored reads well without a backfill. Reasons this does not recognise pass
 * through unchanged — every other detector already writes plain sentences.
 */

const DETECTION_METHOD_TEXT: Record<string, string> = {
  iqr: "Well outside the usual range of amounts for this category",
  "z-score": "Far from the average for this category",
  both: "Two separate checks agreed this amount is unusual for this category",
};

function pesoText(value: number): string {
  return `PHP ${value.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function plainFindingReason(reason: string): string {
  const method = reason.match(/^Detected by (iqr|z-score|both)$/i);
  if (method) return DETECTION_METHOD_TEXT[method[1]!.toLowerCase()]!;

  const baseline = reason.match(/^The category baseline average is (-?\d+(?:\.\d+)?)$/);
  if (baseline) return `Your usual amount in this category is ${pesoText(Number(baseline[1]))}`;

  return reason;
}

/** Stored reasons are untyped JSON; anything that is not a string is dropped. */
export function plainFindingReasons(reasons: unknown): string[] {
  if (!Array.isArray(reasons)) return [];
  return reasons.filter((reason): reason is string => typeof reason === "string").map(plainFindingReason);
}

/**
 * The rule behind an amount flag, and whether the owner's own reviews made it
 * stricter, for the chat's context. Deliberately carries NO peso amounts: the
 * answer checker accepts a figure that appears in context near matching
 * words, so a usual-range amount here could certify a wrong "average". The
 * percentage is written as "percent" for the same reason: it is a rule
 * setting, not a recorded figure. The screens show the range themselves
 * (web lib/findingPresentation, mobile lib/findingEvidence).
 */
export function amountFlagEvidence(metadata: Record<string, unknown>): string[] {
  const num = (key: string) => (typeof metadata[key] === "number" && Number.isFinite(metadata[key]) ? (metadata[key] as number) : null);
  const lines: string[] = [];
  const z = num("zScoreThreshold");
  const fence = num("iqrFenceMultiplier");
  const floor = num("minimumDeviationFraction");
  if (z !== null && fence !== null) {
    lines.push(
      `Rule: flagged when an amount is more than ${z} standard deviations from the category average, or more than ${fence} times the usual range's width outside that range` +
        (floor !== null ? `, and also at least ${Math.round(floor * 100)} percent away from the average` : ""),
    );
  }
  if (metadata.stricterAfterFeedback === true) {
    lines.push("Learned from the owner: recent flags in this category were marked as normal, so FinSight now flags only bigger jumps here");
  }
  return lines;
}
