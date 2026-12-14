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

test("compares paying in full, installments, and buying later from Spending Impact", async ({ page }) => {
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
  await page.route("**/insights/spending-impact/inflow-suggestion?**", (route) => route.fulfill({ json: {
    from: "2026-10-17", to: "2026-12-11", weeks: 8, available: false, reason: "limited_history", weeksWithRecords: 2,
  } }));
  await page.route("**/insights/spending-impact/payment-plans", (route) => {
    expect(route.request().method()).toBe("POST");
    const input = route.request().postDataJSON();
    submitted = input;
    attempts += 1;
    if (attempts === 1) return route.fulfill({ status: 502 });
    const [cash, quote, later] = comparison.scenarios;
    const scenarios = [cash!];
    if (input.installment || input.installmentTerm) scenarios.push(quote!);
    if (input.laterDate) scenarios.push(later!);
    return route.fulfill({ json: { ...comparison, scenarios } });
  });
  await loginViaUi(page);
  await page.goto("/insights/spending-impact");
  await page.getByRole("button", { name: /^Edit Planned amount/i }).click();
  const price = page.getByLabel("Purchase price for payment plans");
  await price.fill("12000");
  await price.press("Enter");
  await expect(page.getByLabel("Planned amount", { exact: true })).toHaveValue("12000.00");
  await expect.poll(() => attempts).toBe(2);
  // Every way to pay is priced up front: a 6-month estimate and paying in full in 30 days.
  expect(submitted).toEqual({ businessProfileId: business.id, purchaseAmount: 12_000, monthlyRate: 3, installmentTerm: 6, laterDate: "2027-01-11" });
  await expect(page.getByText(/^Paying today leaves ₱8,000\.00, but you would be ₱2,000\.00 short on .+, when Rent \(₱4,000\.00\) is due\.$/)).toBeVisible();
  const ways = page.getByRole("group", { name: "Ways to pay" });
  await ways.getByRole("button", { name: /^Buy later/ }).click();
  await page.getByLabel(/Later payment date/).fill("2027-02-15");
  await ways.getByRole("button", { name: /^Pay monthly/ }).click();
  await expect(page.getByRole("button", { name: "6 months", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Use lender quote" }).click();
  await page.getByText("Adjust income and cash reserve").click();
  await expect(page.getByText(/^Only 2 of the last 8 weeks have records/)).toBeVisible();
  await page.getByLabel(/down payment/i).fill("2000");
  await page.getByLabel(/installment amount/i).fill("5400");
  await page.getByLabel(/number of payments/i).fill("2");
  await page.getByLabel(/first (payment|due) date/i).fill("2027-01-31");
  await page.getByLabel(/upfront fee/i).fill("100");
  await page.getByLabel(/monthly (inflow|cash in)/i).fill("1000");
  await page.getByLabel(/minimum cash reserve/i).fill("7000");
  await expect(page.getByText("Quoted monthly payment")).toBeVisible();
  await expect(ways.getByRole("button", { name: /^Pay today/ })).toContainText("Short on");
  await ways.getByRole("button", { name: /^Pay monthly/ }).click();
  await expect(page.getByRole("img", { name: /^Pay monthly: lowest / })).toBeVisible();
  const viewFull = page.getByRole("button", { name: "View full comparison" });
  await viewFull.click();
  const report = page.getByRole("dialog", { name: "Full payment comparison" });
  await expect(report.getByRole("img", { name: /^Cash at each month end\./ })).toBeVisible();
  await expect(report.getByRole("group", { name: "Ways to pay" }).getByRole("button", { name: /^Pay monthly/ })).toContainText("₱12,900.00");
  const installments = report.getByRole("article").filter({ has: page.getByRole("heading", { name: "Pay monthly · month by month" }) });
  await expect(installments.getByText(/first cash shortfall.*₱2,900/i)).toBeVisible();
  await expect(installments.getByText(/first below reserve.*₱1,500/i)).toBeVisible();
  await expect(installments.locator('time[datetime="2027-02-28"]')).toBeVisible();
  await expect(report.getByRole("table")).toHaveCount(1);
  for (const table of await report.getByRole("table").all()) await expect(table).toBeVisible();
  await expect(report.getByRole("list", { name: "Scheduled bills" })).toBeVisible();
  await expect(report.getByRole("img", { name: /^Pay monthly: lowest / })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await report.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(report).not.toBeVisible();
  await expect(viewFull).toBeFocused();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(submitted).toEqual({
    businessProfileId: business.id, purchaseAmount: 12_000,
    installment: { downPayment: 2_000, paymentAmount: 5_400, paymentCount: 2, firstDueDate: "2027-01-31", upfrontFee: 100 },
    laterDate: "2027-02-15", monthlyInflow: 1_000, minimumReserve: 7_000, monthlyRate: 3,
  });
});
