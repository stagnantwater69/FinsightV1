import { expect, test } from "@playwright/test";
import { loginViaUi, mockBackendSession, mockSupabaseAuth, skipTour, TEST_BUSINESS_PROFILE } from "./mocks";

const business = { ...TEST_BUSINESS_PROFILE, availableFunds: 20_000, timezone: "Asia/Manila" };

function month(month: string, openingFunds: number, purchasePayments: number, lowestFunds: number) {
  const scheduledBills = 4_000;
  const expectedInflow = 1_000;
  return {
    month, openingFunds, scheduledBills, purchasePayments, expectedInflow, lowestFunds,
    closingFunds: openingFunds - scheduledBills - purchasePayments + expectedInflow,
  };
}

const comparison = {
  asOfDate: "2026-12-12",
  projectedThrough: "2027-02-28",
  startingFunds: 20_000,
  monthlyInflow: 1_000,
  weeklyInflow: null,
  suggestedLaterDate: null,
  monthlyRate: 3, recommendation: { kind: "cash", payToday: null, shorterTerm: null, billsAloneShort: null },
  minimumReserve: 7_000,
  scheduledBillCount: 3,
  recurringBillsIncluded: true,
  upcomingBills: [
    { date: "2026-12-20", amount: 4_000, label: "Rent" },
    { date: "2027-01-20", amount: 4_000, label: "Rent" },
    { date: "2027-02-20", amount: 4_000, label: "Rent" },
  ],
  baseline: [{ date: "2026-12-12", funds: 20_000 }, { date: "2026-12-20", funds: 16_000 }],
  scenarios: [
    {
      kind: "cash", totalCost: 12_000, dueToday: 12_000, fundsAfterDueToday: 8_000, additionalCost: 0, lowestFunds: -2_000,
      firstShortfall: { date: "2027-02-20", amount: 2_000 }, firstBelowReserve: { date: "2026-12-20", amount: 3_000 },
      payments: [{ date: "2026-12-12", amount: 12_000 }],
      months: [month("2026-12", 20_000, 12_000, 4_000), month("2027-01", 5_000, 0, 1_000), month("2027-02", 2_000, 0, -2_000)],
      timeline: [{ date: "2026-12-12", funds: 20_000 }, { date: "2026-12-20", funds: 16_000 }, { date: "2027-02-20", funds: -2_000 }],
    },
    {
      kind: "installments", totalCost: 12_900, dueToday: 2_100, fundsAfterDueToday: 17_900, additionalCost: 900, lowestFunds: -2_900,
      firstShortfall: { date: "2027-02-28", amount: 2_900 }, firstBelowReserve: { date: "2027-01-31", amount: 1_500 },
      payments: [{ date: "2026-12-12", amount: 2_100 }, { date: "2027-01-31", amount: 5_400 }, { date: "2027-02-28", amount: 5_400 }],
      months: [month("2026-12", 20_000, 2_100, 13_900), month("2027-01", 14_900, 5_400, 5_500), month("2027-02", 6_500, 5_400, -2_900)],
      timeline: [{ date: "2026-12-12", funds: 20_000 }, { date: "2026-12-20", funds: 16_000 }, { date: "2027-02-20", funds: -2_000 }],
    },
    {
      kind: "later", totalCost: 12_000, dueToday: 0, fundsAfterDueToday: 20_000, additionalCost: 0, lowestFunds: -2_000,
      firstShortfall: { date: "2027-02-20", amount: 2_000 }, firstBelowReserve: { date: "2027-02-15", amount: 5_000 },
      payments: [{ date: "2027-02-15", amount: 12_000 }],
      months: [month("2026-12", 20_000, 0, 16_000), month("2027-01", 17_000, 0, 13_000), month("2027-02", 14_000, 12_000, -2_000)],
      timeline: [{ date: "2026-12-12", funds: 20_000 }, { date: "2026-12-20", funds: 16_000 }, { date: "2027-02-20", funds: -2_000 }],
    },
  ],
};

test("compares all installment terms and a quote without choosing a payment method", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-12T02:00:00Z"));
  await skipTour(page);
  await mockSupabaseAuth(page);
  await mockBackendSession(page, { businessProfiles: [business] });
  await page.route("**/insights/spending-impact?**", (route) => route.fulfill({ json: {
    periodDays: 30, periodStart: "2026-11-13", periodEnd: "2026-12-12", plannedAmount: 12_000,
    thresholdPercent: 20, thresholdAmount: 4_000, percentOfFunds: 60, impactBand: "High Impact", exceedsFunds: false,
    funds: { before: 20_000, after: 8_000 }, periodExpenses: { before: 4_000, after: 16_000 },
    availableFunds: 20_000, resultingFunds: 8_000,
  } }));
  let submitted: unknown;
  let attempts = 0;
  await page.route("**/insights/spending-impact/payment-plans", (route) => {
    expect(route.request().method()).toBe("POST");
    const input = route.request().postDataJSON();
    const monthlyRate = input.annualRate === undefined ? input.monthlyRate : input.annualRate / 12;
    submitted = input;
    attempts += 1;
    if (attempts === 1) return route.fulfill({ status: 502 });
    const [cash, quote, later] = comparison.scenarios;
    const scenarios = [cash!];
    if (input.installment) scenarios.push(quote!);
    else if (input.installmentTerm) {
      const interest = input.purchaseAmount * monthlyRate / 100;
      scenarios.push({ ...quote!, dueToday: 0, fundsAfterDueToday: 20_000,
        additionalCost: interest * input.installmentTerm, totalCost: input.purchaseAmount + interest * input.installmentTerm,
        payments: Array.from({ length: input.installmentTerm }, (_, index) => ({
          date: new Date(Date.UTC(2027, index, 12)).toISOString().slice(0, 10),
          amount: input.purchaseAmount / input.installmentTerm + interest,
        })),
      });
    }
    if (input.laterDate) scenarios.push({ ...later!, payments: [{ date: input.laterDate, amount: input.purchaseAmount }] });
    const installmentOptions = [1, 3, 6, 9, 12, 18, 24].map(term => {
      const interest = input.purchaseAmount * monthlyRate / 100 * term;
      const totalCost = input.purchaseAmount + interest;
      return { term, interest, totalCost, firstDue: "2027-01-12", lastDue: new Date(Date.UTC(2027, term - 1, 12)).toISOString().slice(0, 10),
        monthlyPayment: totalCost / term, lastPayment: totalCost / term, lowestFunds: 100, firstShortfall: null, firstBelowReserve: null };
    });
    return route.fulfill({ json: { ...comparison, monthlyRate, scenarios, installmentOptions } });
  });
  await loginViaUi(page);
  await page.goto("/insights/spending-impact");
  const price = page.getByLabel("Planned amount", { exact: true });
  await expect(price).toHaveCount(1);
  await expect(page.getByRole("slider")).toHaveCount(0);
  await price.fill("12000");
  await price.blur();
  await expect(page.getByLabel("Planned amount", { exact: true })).toHaveValue("12000.00");
  await expect.poll(() => attempts).toBe(2);
  const terms = page.getByRole("region", { name: "Installment estimates" });
  await expect(terms.getByRole("listitem")).toHaveCount(7);
  await expect(terms.getByText("₱2,360.00", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Pay (today|later)$/)).toHaveCount(0);
  const rate = page.getByLabel(/^Monthly interest/);
  await rate.fill("0");
  await expect(terms.getByText("₱2,000.00", { exact: true })).toBeVisible();
  await page.getByRole("radio", { name: "Yearly" }).check();
  await page.getByLabel(/^Yearly interest/).fill("12");
  const sixMonths = terms.getByRole("listitem").filter({ hasText: "6 months" });
  await expect(sixMonths).toContainText("₱2,120.00");
  await expect(sixMonths).toContainText("₱12,720.00");
  await page.getByRole("radio", { name: "Monthly" }).check();
  await rate.fill("3");
  await expect(page.getByText(/^(Cash flow|Lender quote|Item and category)$/)).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(terms.getByText("24 months")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(submitted).toEqual({
    businessProfileId: business.id, purchaseAmount: 12_000,
    includeInstallmentOptions: true, installmentTerm: 24, monthlyRate: 3,
  });
});
