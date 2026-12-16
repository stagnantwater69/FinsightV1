import { describe, expect, it, vi } from "vitest";
import type { BusinessProfile } from "@prisma/client";
import { spendingImpactLines } from "../../src/services/aiContext.service";
import { impactBand, NOTICEABLE_BAND_FRACTION } from "../../src/services/analysis.service";

vi.mock("../../src/services/insights.service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  simulateSpendingImpact: vi.fn(async (_user: number, _profile: number, plannedAmount: number) => ({
    plannedAmount,
    funds: { before: 28467, after: 28467 - plannedAmount },
    availableFundsCalculation: { baselineAmount: 55000, ownerFundsAdded: 5000, confirmedSalesAdded: 26041, confirmedExpensesDeducted: 57574 },
    percentOfFunds: (plannedAmount / 28467) * 100,
    impactBand: "Noticeable Impact",
    thresholdPercent: 50,
    thresholdAmount: 14233.5,
    periodExpenses: { before: 0, after: plannedAmount },
    exceedsFunds: false,
  })),
}));

// Regression guard for the drift described in the audit: aiContext.service
// once hardcoded the noticeable-impact fraction as a literal 0.4 instead of
// importing NOTICEABLE_BAND_FRACTION from analysis.service (the documented
// single source of truth). This pins the AI-chat-stated boundary text to
// whatever impactBand() actually computes, so a future change to one without
// the other is caught here instead of silently drifting.

function fakeProfile(largeExpenseThresholdPercent: number): BusinessProfile {
  return {
    id: 1,
    userId: 1,
    name: "Test Biz",
    type: "Sari-Sari Store",
    availableFunds: 48500 as unknown as BusinessProfile["availableFunds"],
    expectedMonthlyExpenses: 60000 as unknown as BusinessProfile["expectedMonthlyExpenses"],
    operatingDays: 26,
    largeExpenseThresholdPercent: largeExpenseThresholdPercent as unknown as BusinessProfile["largeExpenseThresholdPercent"],
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as BusinessProfile;
}

describe("aiContext spending-impact boundary text vs. impactBand()", () => {
  // No amount parsed -> spendingImpactLines describes the bands generically
  // without calling simulateSpendingImpact (no DB access needed here).
  const scenario = { amount: null, label: null, looksLikeScenario: false };

  it("states the same noticeable-impact floor that impactBand() switches on", async () => {
    const thresholdPercent = 25;
    const profile = fakeProfile(thresholdPercent);

    const lines = await spendingImpactLines(1, profile, scenario);
    const summaryLine = lines.find((l) => l.startsWith("An expense is treated as High Impact"));
    expect(summaryLine).toBeDefined();

    const expectedFloor = (thresholdPercent * NOTICEABLE_BAND_FRACTION).toFixed(1);
    expect(summaryLine).toContain(`Noticeable Impact from ${expectedFloor}%`);

    // Tie the stated number back to the actual banding function: right at
    // the stated floor, impactBand() must say Noticeable, and just below it
    // must say Low.
    expect(impactBand(Number(expectedFloor), thresholdPercent)).toBe("Noticeable Impact");
    expect(impactBand(Number(expectedFloor) - 0.01, thresholdPercent)).toBe("Low Impact");
  });

  it.each([10, 15, 20, 30, 40])(
    "stays consistent with impactBand() across different owner thresholds (%d%%)",
    async (thresholdPercent) => {
      const profile = fakeProfile(thresholdPercent);
      const lines = await spendingImpactLines(1, profile, scenario);
      const summaryLine = lines.find((l) => l.startsWith("An expense is treated as High Impact"))!;

      const expectedFloor = (thresholdPercent * NOTICEABLE_BAND_FRACTION).toFixed(1);
      expect(summaryLine).toContain(`Noticeable Impact from ${expectedFloor}%`);
      expect(impactBand(Number(expectedFloor), thresholdPercent)).toBe("Noticeable Impact");
    }
  );
});

it("keeps owner contributions separate from sales in the funds calculation", async () => {
  const lines = await spendingImpactLines(1, fakeProfile(50), { amount: 10000, label: null, looksLikeScenario: true });
  expect(lines.join(" ")).toContain("PHP 55,000.00 opening balance, plus PHP 5,000.00 added by the owner, plus PHP 26,041.00 confirmed sales");
});

it("gives a priced scenario the Noticeable floor the gauge shows, so a 'why noticeable' answer can cite it", async () => {
  const lines = await spendingImpactLines(1, fakeProfile(50), { amount: 10000, label: null, looksLikeScenario: true });
  expect(lines).toContain("- Noticeable Impact starts at 20.0% of available funds, i.e. PHP 5,693.40");
});
