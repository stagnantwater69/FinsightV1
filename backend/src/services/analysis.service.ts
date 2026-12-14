// Shared statistical/financial calculations — used by both the Dashboard
// summary endpoint and the Insights screens. Keep this the single source
// of truth for these formulas; don't let a second, slightly different
// version grow up in either caller.

// ============================================================
// Spending-impact banding
// ============================================================
//
// INTERPRETED CUTOFFS, not adviser-confirmed. The mockup hardcoded 25% of
// Available Business Funds as "high impact" with a "noticeable" band
// starting at 10%. Rather than hardcode both numbers, the top boundary is
// the owner's configurable largeExpenseThresholdPercent and the lower
// boundary is 40% of it — which reproduces the mockup's 10% cutoff
// exactly when the threshold is left at the mockup's 25%.
//
// Note the mockup also had a fourth "Very High Impact" band above 50%
// (2x threshold). Not built — the spec for this step defines three bands.
export const NOTICEABLE_BAND_FRACTION = 0.4;

export type ImpactBand = "Low Impact" | "Noticeable Impact" | "High Impact";

export function impactBand(percentOfFunds: number, thresholdPercent: number): ImpactBand {
  if (percentOfFunds > thresholdPercent) return "High Impact";
  if (percentOfFunds >= thresholdPercent * NOTICEABLE_BAND_FRACTION) return "Noticeable Impact";
  return "Low Impact";
}

// PLACEHOLDER RULE, not adviser-confirmed — a 2 standard-deviation
// Z-score cutoff is a common statistical convention for "unusual" (flags
// roughly the outer ~5% under a normal-ish distribution) but nothing in
// the manuscript pins this sensitivity down. A different threshold is a
// legitimate adviser call.
export const Z_SCORE_THRESHOLD = 2;

// Below this many historical records in a category, mean/stddev are too
// noisy to be a meaningful baseline — report "insufficient history"
// rather than a number that looks precise but isn't.
//
// Raised from 5 to 8 after measurement. At 5 records, leave-one-out scoring
// estimates the baseline standard deviation from only 4 points; removing an
// extreme tightens that baseline enough that the extreme then clears 2 sd. The
// result was 2 false positives in 5 on ordinary categories — both the highest
// and lowest record reported as "unusual". At 8+ that collapses to under 1 in 8,
// while genuine outliers are still caught at every sample size.
export const MIN_HISTORY_FOR_DETECTION = 8;

// A record must ALSO differ from its category mean by at least this fraction
// before being reported. The z-score answers "is this statistically unusual for
// this category?", which on a tightly-clustered category can be true of a
// difference far too small to matter: PHP 187.50 on a category averaging
// PHP 5,000 (3.7%) scored 2.20 and was reported to the owner.
//
// A sari-sari store owner does not consider PHP 5,200 unusual where PHP 5,000
// is normal. This floor is the practical-significance half of the test, sitting
// alongside the statistical half.
export const MIN_DEVIATION_FRACTION = 0.15;

export interface CategoryStats {
  mean: number;
  stdDev: number;
  count: number;
}

// Sample standard deviation (n-1), not population (n) — with the small
// sample sizes this runs on (5-a few dozen records), population stddev
// underestimates spread and would over-flag borderline records.
export function computeCategoryStats(amounts: number[]): CategoryStats {
  const count = amounts.length;
  const mean = amounts.reduce((sum, a) => sum + a, 0) / count;
  const variance = count > 1 ? amounts.reduce((sum, a) => sum + (a - mean) ** 2, 0) / (count - 1) : 0;
  return { mean, stdDev: Math.sqrt(variance), count };
}

export function zScore(amount: number, stats: CategoryStats): number {
  if (stats.stdDev === 0) return 0;
  return (amount - stats.mean) / stats.stdDev;
}

/** How far the amount sits from the category mean, as a fraction of the mean. */
export function deviationFraction(amount: number, stats: CategoryStats): number {
  if (stats.mean === 0) return 0;
  return Math.abs(amount - stats.mean) / Math.abs(stats.mean);
}

/** Modified z-score cutoff (Iglewicz & Hoaglin's scale) for a HIGH amount finding. */
export const HIGH_SEVERITY_MODIFIED_Z = 5;

/**
 * Whether an amount `isUnusualExpense` already reported is HIGH, the severity
 * that notifies the owner.
 *
 * Measured against the median and MAD, not the mean and standard deviation:
 * expense amounts are right-skewed, and "|z| >= 3 or twice the mean" called
 * ordinary large purchases in a wide category HIGH. On the skewed synthetic
 * corpus in ml/experiment/amount_rules.py this cut false HIGH findings from
 * 5.3 to 1.9 per 100 normal records and kept 35 of 39 tenfold errors HIGH.
 * Flagging itself is unchanged, so the Insights list and this agree.
 *
 * HIGH needs both: at least double the median, and a modified z-score of 5.
 * A category with no spread (MAD 0) has only the first test to go on.
 */
export function isHighSeverityAmount(amount: number, baseline: number[]): boolean {
  const sorted = [...baseline].sort((a, b) => a - b);
  const median = percentile(sorted, 0.5);
  if (median === 0) return false;
  const mad = percentile(sorted.map((value) => Math.abs(value - median)).sort((a, b) => a - b), 0.5);
  if (Math.abs(amount - median) / Math.abs(median) < 1) return false;
  return mad === 0 || Math.abs((0.6745 * (amount - median)) / mad) >= HIGH_SEVERITY_MODIFIED_Z;
}

// ============================================================
// The second detector: interquartile range
// ============================================================
// Tukey's convention. A point more than 1.5 IQRs outside the quartiles is the
// standard definition of an outlier and is what the 1.5 refers to; it is not a
// tuned parameter and should not be treated as one.
export const IQR_FENCE_MULTIPLIER = 1.5;

export interface CategoryQuartiles {
  q1: number;
  q3: number;
  iqr: number;
}

/**
 * Linear interpolation between order statistics — the same convention numpy
 * and R use by default, chosen so the numbers here can be checked against
 * either without arguing about quartile definitions first.
 */
function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const index = p * (sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower]!;
  return sorted[lower]! + (index - lower) * (sorted[upper]! - sorted[lower]!);
}

export function computeQuartiles(amounts: number[]): CategoryQuartiles {
  const sorted = [...amounts].sort((a, b) => a - b);
  const q1 = percentile(sorted, 0.25);
  const q3 = percentile(sorted, 0.75);
  return { q1, q3, iqr: q3 - q1 };
}

/** Whether the amount falls outside Tukey's fences for this category. */
export function isOutsideIqrFence(
  amount: number,
  quartiles: CategoryQuartiles,
  fenceMultiplier: number = IQR_FENCE_MULTIPLIER,
): boolean {
  const margin = fenceMultiplier * quartiles.iqr;
  return amount < quartiles.q1 - margin || amount > quartiles.q3 + margin;
}

/**
 * Whether a record should be reported to the owner as unusual.
 *
 * Two independent statistical tests, then one practical gate:
 *
 *   (z-score says unusual  OR  IQR says unusual)  AND  materially different
 *
 * WHY TWO TESTS RATHER THAN ONE. The z-score measures a record against a mean
 * and standard deviation that the record itself helps define, which makes it
 * blind in two situations that are ordinary in a small shop's books. Both were
 * measured on the leave-one-out baselines this actually runs against:
 *
 *   - A CATEGORY WITH NO SPREAD. Rent paid at exactly the same amount every
 *     month gives a baseline standard deviation of 0, so zScore divides by
 *     zero and its guard returns 0. A month at ten times the usual rent scores
 *     z = 0.00 and is invisible — not "borderline", structurally undetectable.
 *     This is the case that most deserves an owner's attention and it was the
 *     one case the old rule could never report.
 *   - MASKING BY OTHER OUTLIERS. With three unusually large records out of
 *     ten, each one inflates the standard deviation the others are measured
 *     against: |z| falls to 1.76 and none are flagged.
 *
 * The IQR is built from quartiles, which barely move when a few extreme
 * records are present, so it catches both. It flags every one of the cases
 * above. That complementarity is the reason for having both rather than
 * picking whichever looks better on average.
 *
 * WHY THE TESTS ARE OR-ED BUT THE FLOOR IS AND-ED. Each test is blind in a
 * different place, so requiring both to agree would inherit both blind spots.
 * The deviation floor is not a third opinion about whether something is
 * unusual — it is the question "is this difference large enough for a shop
 * owner to care", and that has to hold no matter which test fired. It is also
 * what keeps the no-spread case honest: with an IQR of 0 every fence collapses
 * onto the quartile, so without the floor a category of identical PHP 500
 * records would report PHP 501 as unusual.
 */
export function isUnusualExpense(
  amount: number,
  stats: CategoryStats,
  quartiles: CategoryQuartiles,
  thresholds: { zScoreThreshold?: number; iqrFenceMultiplier?: number; minimumDeviationFraction?: number } = {},
): boolean {
  const zScoreThreshold = thresholds.zScoreThreshold ?? Z_SCORE_THRESHOLD;
  const minimumDeviationFraction = thresholds.minimumDeviationFraction ?? MIN_DEVIATION_FRACTION;
  const statisticallyUnusual =
    Math.abs(zScore(amount, stats)) > zScoreThreshold
    || isOutsideIqrFence(amount, quartiles, thresholds.iqrFenceMultiplier);

  return statisticallyUnusual && deviationFraction(amount, stats) >= minimumDeviationFraction;
}

/** Which test reported the record. Carried to the owner-facing output so a
 *  flag can be explained rather than just asserted. */
export function detectionMethod(
  amount: number,
  stats: CategoryStats,
  quartiles: CategoryQuartiles,
  thresholds: { zScoreThreshold?: number; iqrFenceMultiplier?: number } = {},
): "z-score" | "iqr" | "both" {
  const byZ = Math.abs(zScore(amount, stats)) > (thresholds.zScoreThreshold ?? Z_SCORE_THRESHOLD);
  const byIqr = isOutsideIqrFence(amount, quartiles, thresholds.iqrFenceMultiplier);
  if (byZ && byIqr) return "both";
  return byZ ? "z-score" : "iqr";
}

// ============================================================
// Leave-one-out scan (amortised)
// ============================================================
//
// WHAT THIS REPLACES AND WHY. The unusual-expense scan on the expense-behaviour
// insight used to rebuild each candidate's baseline from scratch:
//
//     const baseline = records.filter(r => r.id !== candidate.id).map(...)
//     computeCategoryStats(baseline); computeQuartiles(baseline);
//
// which is an array copy, a full mean/variance pass and a full SORT per
// candidate — O(n^2 log n) for a category, on a synchronous code path an
// authenticated GET holds the event loop for. Measured on this machine against
// one category of uniform-random amounts: 198ms at 1,000 records, 851ms at
// 2,000, 4,830ms at 5,000. The Dashboard calls that endpoint on every mount.
//
// THE RULE THIS OBEYS: the numbers must not move. Nothing below changes a
// threshold, a test, or a formula — only how many times each formula is
// evaluated. The quartile half is bit-for-bit identical (same order statistics,
// same interpolation arithmetic, just indexed rather than re-sorted). The
// mean/standard-deviation half is identical to within double-precision
// associativity, EXCEPT on the one family of inputs where an O(1) update is
// genuinely ill-conditioned — and those are detected and computed the old way.
//
// WHY THE FALLBACK IS NECESSARY, since "just use sum and sum-of-squares" is the
// obvious shortcut and it is wrong here. Removing the candidate removes the
// term that dominates the sum of squares precisely when the candidate is an
// extreme outlier — which is the case this detector exists to find. The
// remainder is then the difference of two nearly equal large numbers and can
// lose every significant digit: a category of identical PHP 1,234.56 rents plus
// one large record has a true leave-one-out standard deviation near zero, and
// the cancelling form can report ~1e-5 instead. The reported z-score would then
// be off by orders of magnitude and the ordering of the flagged list with it.
// So a candidate whose own term dominates is recomputed exactly. At most about
// nine candidates per category can satisfy that test (their squared deviations
// must each exceed an eighth of a total that contains all of them), so the
// fallback cannot reintroduce the quadratic it replaces.
//
// THAT COUNTING ARGUMENT ONLY COVERS THE DOMINANT-TERM TEST. The condition has
// a second arm, a shifted sum that is not positive at all, and every candidate
// can satisfy it at once: a category of N identical amounts has a sum of
// squared deviations of exactly zero. 20,000 such records made a GET the
// Dashboard calls on mount do ~4e8 synchronous operations. So this arm is
// budgeted too, and past the cap the two agree by construction — no measurable
// spread means the clamped amortised variance and an exact recompute are both
// zero.
//
// A second, budgeted fallback recomputes any candidate that the amortised pass
// says is unusual, so every number actually REPORTED to an owner comes from the
// original code path bit-for-bit. That one is capped, because a pathological
// category could flag everything; past the cap the amortised values are used,
// which by construction are the well-conditioned ones.

/** Squared-deviation share above which an O(1) leave-one-out update is not trusted. */
const ILL_CONDITIONED_SHARE = 0.125;
/** Cap on the "recompute exactly so the reported figure is bit-identical" fallback, per category. */
const EXACT_RECOMPUTE_BUDGET = 32;
/** Cap on the degenerate-input recompute (non-positive shifted sum), per category. */
const ILL_CONDITIONED_RECOMPUTE_BUDGET = 64;

export interface LeaveOneOutRecord {
  id: number;
  amount: number;
}

export interface UnusualExpenseHit {
  id: number;
  categoryId: number;
  amount: number;
  zScore: number;
  categoryMean: number;
  categoryStdDev: number;
  detectedBy: "z-score" | "iqr" | "both";
}

export interface UnusualExpenseScan {
  unusual: UnusualExpenseHit[];
  insufficientHistory: { categoryId: number; historyCount: number }[];
}

/** Index of one occurrence of `value` in an ascending array. */
function firstIndexOf(sorted: number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (sorted[mid]! < value) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * `percentile` over `sorted` with the element at `removeIdx` left out.
 *
 * Deliberately the same expression as `percentile`, index-shifted rather than
 * rewritten, so the arithmetic — and therefore the result — is identical to
 * sorting the filtered array and calling `percentile` on it.
 */
function percentileWithout(sorted: number[], removeIdx: number, p: number): number {
  const length = sorted.length - 1;
  const at = (i: number) => sorted[i < removeIdx ? i : i + 1]!;
  if (length === 0) return 0;
  if (length === 1) return at(0);
  const index = p * (length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return at(lower);
  return at(lower) + (index - lower) * (at(upper) - at(lower));
}

/**
 * Leave-one-out unusual-expense detection over pre-grouped category records.
 *
 * `isCandidate` decides which records may be REPORTED; every record in the
 * category still contributes to the baselines, exactly as before. Categories
 * are visited in the map's own order and records in array order, so the output
 * order matches the loop this replaces.
 */
export function scanUnusualExpenses(
  byCategory: Map<number, LeaveOneOutRecord[]>,
  isCandidate: (id: number) => boolean,
  thresholds: { zScoreThreshold?: number; iqrFenceMultiplier?: number; minimumDeviationFraction?: number } = {},
): UnusualExpenseScan {
  const unusual: UnusualExpenseHit[] = [];
  const insufficientHistory: { categoryId: number; historyCount: number }[] = [];

  for (const [categoryId, records] of byCategory) {
    if (records.length < MIN_HISTORY_FOR_DETECTION) {
      insufficientHistory.push({ categoryId, historyCount: records.length });
      continue;
    }

    const count = records.length;
    const amounts = records.map((r) => r.amount);
    const sorted = [...amounts].sort((a, b) => a - b);
    const total = amounts.reduce((sum, a) => sum + a, 0);
    const fullMean = total / count;
    // Both accumulated about the full mean, which keeps every term the size of
    // the actual spread rather than the size of the amounts themselves.
    let deviationSum = 0;
    let squaredDeviationSum = 0;
    for (const a of amounts) {
      deviationSum += a - fullMean;
      squaredDeviationSum += (a - fullMean) ** 2;
    }

    let exactBudget = EXACT_RECOMPUTE_BUDGET;
    let illConditionedBudget = ILL_CONDITIONED_RECOMPUTE_BUDGET;
    const exactStatsFor = (id: number) =>
      computeCategoryStats(records.filter((r) => r.id !== id).map((r) => r.amount));

    for (const candidate of records) {
      if (!isCandidate(candidate.id)) continue;

      const baselineCount = count - 1;
      const mean = (total - candidate.amount) / baselineCount;
      // Shift the accumulated sums from `fullMean` to this candidate's baseline
      // mean: sum((x-m)^2) = sum((x-M)^2) + n(M-m)^2 + 2(M-m)sum(x-M).
      const shift = fullMean - mean;
      const shiftedSquares = squaredDeviationSum + count * shift * shift + 2 * shift * deviationSum;
      const ownShare = (candidate.amount - mean) ** 2;
      const variance = baselineCount > 1 ? Math.max(0, shiftedSquares - ownShare) / (baselineCount - 1) : 0;

      let stats: CategoryStats = { mean, stdDev: Math.sqrt(variance), count: baselineCount };
      let exact = false;
      // Same two arms as before, in the same order, so which one a candidate
      // takes is unchanged. The non-positive arm now spends a budget, because
      // it is the one the counting argument in the note above does not bound.
      if (!(shiftedSquares > 0)) {
        if (illConditionedBudget > 0) {
          illConditionedBudget -= 1;
          stats = exactStatsFor(candidate.id);
          exact = true;
        }
      } else if (ownShare > ILL_CONDITIONED_SHARE * shiftedSquares) {
        stats = exactStatsFor(candidate.id);
        exact = true;
      }

      const removeIdx = firstIndexOf(sorted, candidate.amount);
      const q1 = percentileWithout(sorted, removeIdx, 0.25);
      const q3 = percentileWithout(sorted, removeIdx, 0.75);
      const quartiles: CategoryQuartiles = { q1, q3, iqr: q3 - q1 };

      if (!isUnusualExpense(candidate.amount, stats, quartiles, thresholds)) continue;

      // Reported figures come from the original expression wherever the budget
      // allows, so an owner-visible number is never a re-derivation.
      if (!exact && exactBudget > 0) {
        exactBudget -= 1;
        stats = exactStatsFor(candidate.id);
        if (!isUnusualExpense(candidate.amount, stats, quartiles, thresholds)) continue;
      }

      unusual.push({
        id: candidate.id,
        categoryId,
        amount: candidate.amount,
        zScore: zScore(candidate.amount, stats),
        categoryMean: stats.mean,
        categoryStdDev: stats.stdDev,
        detectedBy: detectionMethod(candidate.amount, stats, quartiles, thresholds),
      });
    }
  }

  return { unusual, insufficientHistory };
}

