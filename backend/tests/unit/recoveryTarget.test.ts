import { describe, expect, it } from "vitest";
import { breakEven, computeRecovery, recoveryHistoryRow, recoveryInsights, salesTargetFigures } from "../../src/lib/recoveryTarget";

const none = { count: 0, amount: 0 };
const month = (sales: number, variableCosts: number, fixedCosts: number, key = "2026-12") =>
  ({ month: key, sales, variableCosts, fixedCosts });
const run = (sales: number, variable: number, fixed: number, extra: Partial<Parameters<typeof computeRecovery>[0]> = {}) =>
  computeRecovery({ current: { ...month(sales, variable, fixed), expectedBills: 0 }, previous: null, pending: none, ...extra });

describe("recovery target formulas", () => {
  it("matches the displayed break-even exactly when desired profit is zero", () => {
    const recovery = run(0.91, 0.89, 0.01);
    expect(salesTargetFigures(recovery, 0, null, 25, 31).monthly).toEqual(recovery.target);
  });

  it("matches the spec's worked example", () => {
    const r = run(100_000, 40_000, 30_000);
    expect(r.contributionMargin).toBe(60_000);
    expect(r.marginRatio).toBe(0.6);
    expect(r.marginPercent).toBe(60);
    expect(r.target).toBe(50_000);
    expect(r.progress).toBe(200);
    expect(r.remaining).toBe(0);
    expect(r.salesAboveTarget).toBe(50_000);
    expect(r.estimatedProfit).toBe(30_000);
    expect(r.status).toBe("exceeded");
    expect(r.costs).toEqual({ fixed: 30_000, recordedFixed: 30_000, expectedBills: 0, variable: 40_000, total: 70_000 });
  });

  it("shows the monthly gap without daily pacing", () => {
    // CMR 0.6, fixed 30,000 → target 50,000; 32,500 sold → 65%, 17,500 left
    const r = run(32_500, 13_000, 30_000);
    expect(r.target).toBe(50_000);
    expect(r.progress).toBe(65);
    expect(r.remaining).toBe(17_500);
    expect(r.estimatedProfit).toBe(-10_500);
    expect(r).not.toHaveProperty("dailyNeeded");
    expect(r).not.toHaveProperty("openDaysLeft");
    expect(r.status).toBe("below_target");
  });

  it("is 100% exactly at break-even", () => {
    const r = run(50_000, 20_000, 30_000);
    expect(r.status).toBe("reached");
    expect(r.progress).toBe(100);
    expect(r.estimatedProfit).toBe(0);
  });

  it("keeps a one-cent gap distinct from break-even and ignores floating point noise", () => {
    const result = run(49_999.99, 20_000, 30_000);
    expect(result.status).toBe("below_target");
    expect(result.progress).toBeLessThan(100);
    expect(result.remaining).toBeGreaterThan(0);
    expect(run(0.3, 0.1 + 0.2, 10).marginWarning).toBe("zero");
    expect(run(0.3, 0.1, 0.2).estimatedProfit).toBe(0);
  });

  it("has no target and no fabricated numbers for a new business", () => {
    const r = run(0, 0, 0);
    expect(r.status).toBe("insufficient_data");
    expect(r.target).toBeNull();
    expect(r.progress).toBeNull();
    expect(r.marginRatio).toBeNull();
  });

  it("never divides by a zero or negative margin", () => {
    const negative = run(10_000, 12_000, 5_000);
    expect(negative.status).toBe("no_positive_margin");
    expect(negative.target).toBeNull();
    expect(negative.marginWarning).toBe("negative");
    expect(run(10_000, 10_000, 5_000).marginWarning).toBe("zero");
    for (const r of [negative, run(0, 5_000, 5_000)]) {
      expect(Object.values(r).some((v) => typeof v === "number" && !Number.isFinite(v))).toBe(false);
    }
  });

  const previous = month(100_000, 40_000, 30_000, "2026-11");
  it("never turns a loss into a success using last month's margin", () => {
    expect(run(60_000, 65_000, 30_000, { previous, dayOfMonth: 1 })).toMatchObject({
      status: "no_positive_margin", target: null, progress: null, remaining: null, marginWarning: "negative",
      marginBasis: "this_month", estimatedProfit: -35_000,
    });
    expect(run(60_000, 60_000, 30_000, { previous, dayOfMonth: 2 }).target).toBeNull();
  });

  it("uses reliable history only as a first-week estimate before sales", () => {
    expect(run(0, 0, 30_000, { previous, dayOfMonth: 7 })).toMatchObject({
      status: "needs_review", target: 50_000, progress: null, remaining: null, salesAboveTarget: null,
      marginBasis: "previous_month", marginBasisMonth: "2026-11",
    });
    expect(run(0, 0, 30_000, { previous, dayOfMonth: 8 }).target).toBeNull();
    for (const prior of [{ ...previous, variableCosts: 0 }, { ...previous, fixedCosts: 0 },
      { ...previous, pending: { amount: 1, count: 1 } }, { ...previous, bulk: true }]) {
      expect(run(0, 0, 30_000, { previous: prior, dayOfMonth: 1 }).target).toBeNull();
    }
  });

  it("withholds success when costs may be incomplete or span months", () => {
    expect(run(50_000, 0, 30_000)).toMatchObject({ status: "needs_review", progress: null, target: null });
    expect(run(50_000, 0, 30_000, { allowsZeroVariable: true }).status).toBe("exceeded");
    expect(run(50_000, 0, 30_000, { previous, allowsZeroVariable: true }).status).toBe("needs_review");
    expect(run(500, 100, 200, { pending: { count: 1, amount: 30 } }).progress).toBeNull();
    expect(recoveryHistoryRow(month(50_000, 0, 30_000), false).status).toBe("needs_review");
    expect(recoveryHistoryRow(month(50_000, 20_000, 0), false).status).toBe("needs_review");
    expect(recoveryHistoryRow({ ...previous, bulk: true }, false).status).toBe("needs_review");
  });

  it("adds unpaid expected bills to recorded monthly bills", () => {
    const r = computeRecovery({ current: { ...month(10_000, 4_000, 15_000), expectedBills: 15_000 }, previous: null, pending: none });
    expect(r.costs.fixed).toBe(30_000);
    expect(r.target).toBe(50_000);
    expect(r.estimatedProfit).toBe(-24_000);
  });

  it("shows a zero target without progress when there are no monthly bills", () => {
    const r = run(10_000, 4_000, 0);
    expect(r.status).toBe("no_fixed_costs");
    expect(r.target).toBe(0);
    expect(r.progress).toBeNull();
  });

  it("flags expenses waiting for review when they are a significant share", () => {
    expect(run(100_000, 40_000, 30_000, { pending: { count: 3, amount: 7_000 } }).status).toBe("needs_review");
    expect(run(100_000, 40_000, 30_000, { pending: { count: 1, amount: 500 } }).status).toBe("exceeded");
  });

  it("flags even a small pending cost when it could reverse a break-even verdict", () => {
    const pending = { count: 1, amount: 1 };
    expect(run(50_000, 20_000, 30_000, { pending }).status).toBe("needs_review");
    expect(recoveryHistoryRow({ ...month(50_000, 20_000, 30_000), pending }, false).status).toBe("needs_review");
  });
});

describe("recovery history and insights", () => {
  it("rates finished months on their own records only", () => {
    expect(recoveryHistoryRow(month(45_000, 18_000, 30_000), false)).toEqual({ month: "2026-12", sales: 45_000, target: 50_000, status: "below_target" });
    expect(recoveryHistoryRow(month(0, 0, 0), false).status).toBe("no_data");
    expect(recoveryHistoryRow(month(0, 100, 0), false).status).toBe("no_sales");
    expect(recoveryHistoryRow(month(100, 200, 0), false).status).toBe("no_positive_margin");
    expect(breakEven(100, 40, 30).target).toBe(50);
  });

  it("explains margin and bill changes without recommending cuts", () => {
    const current = month(100_000, 40_000, 32_500);
    const previous = month(100_000, 48_000, 30_000, "2026-11");
    const summary = computeRecovery({ current: { ...current, expectedBills: 0 }, previous, pending: none });
    const insights = recoveryInsights(summary, current, previous);
    expect(insights.map((i) => i.kind)).toEqual(["margin_change", "bills_up", "what_if"]);
    expect(insights[0]!.message).toContain("₱0.60");
    expect(insights[0]!.message).toContain("₱0.52");
    expect(insights[1]!.message).toContain("₱2,500.00");
    expect(insights.map((i) => i.message).join(" ")).not.toMatch(/\b(cut|reduce|cheaper|trim)\b/i);
  });
});
