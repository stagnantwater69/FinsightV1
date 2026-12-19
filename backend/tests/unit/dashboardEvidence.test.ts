import { describe, expect, it } from "vitest";
import { computeRecovery } from "../../src/lib/recoveryTarget";
import { entryPattern, recoveryEvidence } from "../../src/services/dashboardEvidence";

function example(days: number | null = 5) {
  return {
    ...computeRecovery({
      current: { month: "2026-12", sales: 40000, variableCosts: 20000, fixedCosts: 25000, expectedBills: 0 },
      pending: { count: 0, amount: 0 }, previous: null,
    }),
    asOf: "2026-12-23", categories: [], insights: [], expectedBills: [],
    analysisBasis: { openDaysAfterToday: days, previous: null },
  };
}

describe("dashboard evidence", () => {
  it("divides the remaining sales gap, not the full target or uncovered bills", () => {
    const result = recoveryEvidence(example());
    expect(result?.support.pace?.scenario).toContain("₱2,000.00");
    expect(result?.support.pace?.finding).toContain("5 open days after today");
    expect(recoveryEvidence(example(3))?.support.pace?.scenario).toContain("₱3,333.34");
  });

  it("does not invent a pace for missing schedules, closed days or covered bills", () => {
    expect(recoveryEvidence(example(null))?.support.pace).toBeUndefined();
    expect(recoveryEvidence(example(0))?.support.pace).toBeUndefined();
    expect(recoveryEvidence({ ...example(), status: "reached", remaining: 0 })?.support.pace).toBeUndefined();
  });

  it("withholds scenarios on unreliable or borrowed estimates", () => {
    expect(recoveryEvidence({ ...example(), marginBasis: "previous_month" })).toBeNull();
    expect(recoveryEvidence({ ...example(), marginRatio: 0 })).toBeNull();
    expect(recoveryEvidence({ ...example(), reviewReasons: ["Verify stock"] })).toBeNull();
    expect(recoveryEvidence({ ...example(), pending: { count: 1, amount: 1, significant: false } })).toBeNull();
  });

  it("prioritizes stock timing uncertainty over a sales pace", () => {
    const result = recoveryEvidence({ ...example(), insights: [
      { kind: "possible_bulk", title: "Check", message: "Some supplies may cover later months." },
    ] });
    expect(Object.keys(result!.support)).toEqual(["stock"]);
  });

  it("keeps the profit goal separate from the remaining break-even gap", () => {
    const result = recoveryEvidence({ ...example(), salesTarget: { desiredProfit: 7500, monthly: 65000, provisional: false } });
    expect(result?.support.goal?.scenario).toContain("₱15,000.00 in sales above break-even");
    expect(result?.support.pace?.scenario).toContain("₱2,000.00");
  });

  it("uses the next included bill without exposing the bill label", () => {
    const result = recoveryEvidence({ ...example(), expectedBills: [
      { amount: 500, dueDate: "2026-12-27", label: "Private name" },
      { amount: 250, dueDate: "2026-12-24", label: "Private account" },
    ] });
    expect(result?.support.expected?.finding).toContain("₱250.00");
    expect(JSON.stringify(result)).not.toContain("Private");
  });

  it("avoids weak or unchanged comparisons and uses the unrounded prior average", () => {
    const row = { previous: 1000, current: 1200, recordCount: 4, categoryName: "Inventory" };
    expect(entryPattern(row, 0)).toBeNull();
    expect(entryPattern(row, 1)).toBeNull();
    expect(entryPattern({ ...row, current: 1000 }, 4)).toBeNull();
    expect(entryPattern(row, 3)?.scenario).toContain("₱1,333.33");
  });
});
