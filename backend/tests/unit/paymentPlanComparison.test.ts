import { describe, expect, it } from "vitest";
import { buildPaymentPlans, installmentOptions, projectPaymentPlans, recommendApproach, weeklyInflowSuggestion } from "../../src/lib/paymentPlanComparison";

const date = (key: string) => new Date(`${key}T00:00:00.000Z`);

describe("payment plan projection", () => {
  it("does not search for a cash purchase date when only installments are displayed", () => {
    const plan = buildPaymentPlans({ purchaseAmount: 12000, installmentTerm: 24, weeklyInflow: 300 }, date("2026-12-18"));
    const result = projectPaymentPlans(plan, 2500, [], true);
    expect(result.scenarios.map(row => row.kind)).toEqual(["installments"]);
    expect(result.suggestedLaterDate).toBeNull();
  });

  it("shows all terms with exact final payments and each term's own cash horizon", () => {
    const rows = installmentOptions({ purchaseAmount: 1000, monthlyRate: 3 }, date("2026-01-31"), 1200,
      [{ nextDueDate: date("2026-03-10"), expectedAmount: 150, intervalDays: 0 }]);
    expect(rows.map(row => row.term)).toEqual([1, 3, 6, 9, 12, 18, 24]);
    expect(rows[0]).toMatchObject({ firstDue: "2026-02-28", lowestFunds: 170, firstShortfall: null });
    expect(rows[1]).toMatchObject({
      monthlyPayment: 363.33, lastPayment: 363.34, lastDue: "2026-04-30",
      totalCost: 1090, interest: 90, firstShortfall: { date: "2026-04-30", amount: 40 },
    });
    for (const row of rows) {
      expect(Math.round(row.monthlyPayment * 100) * (row.term - 1) + Math.round(row.lastPayment * 100))
        .toBe(Math.round(row.totalCost * 100));
    }
  });

  it("keeps the installment anchor through February, aggregates today's fees, and preserves exact centavos", () => {
    const plan = buildPaymentPlans({
      purchaseAmount: 3.3,
      installment: { downPayment: 0.01, upfrontFee: 0.02, paymentAmount: 1.11, paymentCount: 3, firstDueDate: "2026-01-31" },
      laterDate: "2026-02-28",
    }, date("2026-01-31"));

    const result = projectPaymentPlans(plan, 4, []);

    expect(result).toMatchObject({
      recurringBillsIncluded: true, monthlyInflow: null, scheduledBillCount: 0,
      scenarios: [
        { kind: "cash", totalCost: 3.3, dueToday: 3.3, additionalCost: 0, lowestFunds: 0.7 },
        {
          kind: "installments", totalCost: 3.36, dueToday: 1.14, additionalCost: 0.06, lowestFunds: 0.64,
          payments: [
            { date: "2026-01-31", amount: 1.14 },
            { date: "2026-02-28", amount: 1.11 },
            { date: "2026-03-31", amount: 1.11 },
          ],
        },
        { kind: "later", totalCost: 3.3, dueToday: 0, additionalCost: 0, lowestFunds: 0.7 },
      ],
    });
    for (const scenario of result.scenarios) {
      expect(scenario.months.map(({ month }) => month)).toEqual(["2026-01", "2026-02", "2026-03"]);
    }
  });

  it("moves one overdue bill to today and checks cash and reserve before month-end inflow", () => {
    const plan = buildPaymentPlans({ purchaseAmount: 80, laterDate: "2026-07-01", monthlyInflow: 25, minimumReserve: 40 }, date("2026-06-30"));

    const result = projectPaymentPlans(plan, 100, [{ nextDueDate: date("2026-06-25"), intervalDays: 30, expectedAmount: 30 }]);

    expect(result.scheduledBillCount).toBe(2);
    expect(result.scenarios).toMatchObject([
      {
        kind: "cash", lowestFunds: -15,
        firstShortfall: { date: "2026-06-30", amount: 10 },
        firstBelowReserve: { date: "2026-06-30", amount: 50 },
        months: [
          { month: "2026-06", openingFunds: 100, scheduledBills: 30, purchasePayments: 80, expectedInflow: 25, closingFunds: 15, lowestFunds: -10 },
          { month: "2026-07", openingFunds: 15, scheduledBills: 30, purchasePayments: 0, expectedInflow: 25, closingFunds: 10, lowestFunds: -15 },
        ],
      },
      {
        kind: "later", lowestFunds: -15,
        firstShortfall: { date: "2026-07-25", amount: 15 },
        firstBelowReserve: { date: "2026-07-01", amount: 25 },
      },
    ]);
    expect(result.scenarios[0]!.timeline).toEqual([
      { date: "2026-06-30", funds: 100 }, { date: "2026-06-30", funds: -10 }, { date: "2026-06-30", funds: 15 },
      { date: "2026-07-25", funds: -15 }, { date: "2026-07-31", funds: 10 },
    ]);
    expect(result.baseline).toEqual([
      { date: "2026-06-30", funds: 100 }, { date: "2026-06-30", funds: 70 }, { date: "2026-06-30", funds: 95 },
      { date: "2026-07-25", funds: 65 }, { date: "2026-07-31", funds: 90 },
    ]);
  });

  it("keeps a negative actual balance and does not invent inflow or bills", () => {
    const plan = buildPaymentPlans({ purchaseAmount: 0.08 }, date("2026-02-01"));

    const result = projectPaymentPlans(plan, -3.42, null);

    expect(result).toMatchObject({
      startingFunds: -3.42, monthlyInflow: null, recurringBillsIncluded: false, scheduledBillCount: 0,
      scenarios: [{
        kind: "cash", lowestFunds: -3.5, firstShortfall: { date: "2026-02-01", amount: 3.5 },
        months: [
          { month: "2026-02", openingFunds: -3.42, purchasePayments: 0.08, expectedInflow: 0, closingFunds: -3.5 },
          { month: "2026-03", closingFunds: -3.5 },
          { month: "2026-04", closingFunds: -3.5 },
        ],
      }],
    });
  });

  it("looks 60 days ahead when paying today is the only option, and names the bills it counts", () => {
    const plan = buildPaymentPlans({ purchaseAmount: 500 }, date("2026-12-12"));

    const result = projectPaymentPlans(plan, 2_500, [
      { nextDueDate: date("2026-12-18"), intervalDays: 30, expectedAmount: 3_500, label: "Rent" },
      { nextDueDate: date("2027-01-20"), intervalDays: 0, expectedAmount: 100.5 },
      { nextDueDate: date("2027-03-01"), intervalDays: 0, expectedAmount: 999, label: "Past the horizon" },
    ]);

    // Dec 12 + 60 days is Feb 10, so the projection runs to the end of February.
    expect(result.projectedThrough).toBe("2027-02-28");
    expect(result.upcomingBills).toEqual([
      { date: "2026-12-18", amount: 3_500, label: "Rent" },
      { date: "2027-01-17", amount: 3_500, label: "Rent" },
      { date: "2027-01-20", amount: 100.5, label: "Scheduled bill" },
      { date: "2027-02-16", amount: 3_500, label: "Rent" },
    ]);
    expect(result.scenarios[0]).toMatchObject({
      kind: "cash", dueToday: 500, fundsAfterDueToday: 2_000,
      firstShortfall: { date: "2026-12-18", amount: 1_500 },
    });
  });

  it("splits the price into equal monthly parts that add up to it exactly, from a month after today", () => {
    const plan = buildPaymentPlans({ purchaseAmount: 1_000.01, installmentTerm: 3 }, date("2026-01-31"));

    const result = projectPaymentPlans(plan, 5_000, []);

    expect(result.scenarios[1]).toMatchObject({
      kind: "installments", estimated: true, totalCost: 1_000.01, dueToday: 0, additionalCost: 0, fundsAfterDueToday: 5_000,
      // A due day past the month's end moves to the last day, as a lender's schedule does.
      payments: [
        { date: "2026-02-28", amount: 333.33 },
        { date: "2026-03-31", amount: 333.33 },
        { date: "2026-04-30", amount: 333.35 },
      ],
    });
    expect(result.scenarios[0]).toMatchObject({ kind: "cash", estimated: false });
    expect(result.projectedThrough).toBe("2026-04-30");
  });

  it("rejects an aggregate that cannot be serialized to the centavo", () => {
    const today = date("2026-01-01");
    const plan = buildPaymentPlans({ purchaseAmount: 0.01 }, today);
    const schedules = Array.from({ length: 400 }, () => ({
      nextDueDate: today, intervalDays: 1, expectedAmount: 9_999_999_999.99,
    }));

    expect(() => projectPaymentPlans(plan, 10, schedules)).toThrow(/too large.*centavo/);
  });

  it("adds weekly inflow every 7 days after that day's payments, and suggests when paying later avoids the shortfall", () => {
    const plan = buildPaymentPlans({ purchaseAmount: 1_000, weeklyInflow: 400 }, date("2026-12-01"));

    const result = projectPaymentPlans(plan, 1_200, [
      { nextDueDate: date("2026-12-08"), intervalDays: 0, expectedAmount: 500, label: "Rent" },
    ]);

    // Dec 8: 200 left after paying today, the 500 bill makes it -300, then the first 400 comes in.
    expect(result.weeklyInflow).toBe(400);
    expect(result.scenarios[0]).toMatchObject({ firstShortfall: { date: "2026-12-08", amount: 300 } });
    expect(result.scenarios[0]!.months[0]).toMatchObject({ month: "2026-12", expectedInflow: 1_600 });
    // Waiting until after the Dec 8 inflow keeps cash above zero: 1,200 - 500 + 400 = 1,100 on Dec 8, then 1,100 - 1,000 on Dec 9.
    expect(result.suggestedLaterDate).toBe("2026-12-09");
  });

  it("never suggests waiting when no inflow is expected", () => {
    const plan = buildPaymentPlans({ purchaseAmount: 1_000 }, date("2026-12-01"));
    const result = projectPaymentPlans(plan, 500, []);
    expect(result.scenarios[0]!.firstShortfall).not.toBeNull();
    expect(result.suggestedLaterDate).toBeNull();
  });
});

describe("weekly inflow suggestion", () => {
  it("takes the lower quartile of weeks with records, not the average", () => {
    expect(weeklyInflowSuggestion([1_000, 800, 1_000, 1_000, null, 1_000, 1_000, 5_000])).toEqual({
      available: true, weeksWithRecords: 7, averageWeekly: 1_542.85, suggestedWeekly: 1_000,
    });
  });

  it("says when there is too little history or no money left over", () => {
    expect(weeklyInflowSuggestion([1_000, null, null, 500, 700, null, 900, 100])).toEqual({
      available: false, reason: "limited_history", weeksWithRecords: 5,
    });
    expect(weeklyInflowSuggestion([-200, -100, 50, 0, -10, -20, 30, -5])).toMatchObject({
      available: false, reason: "no_net_inflow", weeksWithRecords: 8,
    });
  });
});

describe("annual flat interest", () => {
  const today = date("2026-01-31");

  it("matches a 1% monthly estimate for a 12% yearly quote on 12,000 across all terms", () => {
    const annual = installmentOptions({ purchaseAmount: 12000, annualRate: 12 }, today, 14000, []);
    expect(annual).toEqual(installmentOptions({ purchaseAmount: 12000, monthlyRate: 1 }, today, 14000, []));
    expect(annual.find(row => row.term === 6)).toMatchObject({ monthlyPayment: 2120, interest: 720, totalCost: 12720 });
  });

  it("keeps fractional monthly rates precise and reconciles the last centavos", () => {
    const plan = buildPaymentPlans({ purchaseAmount: 1000, installmentTerm: 12, annualRate: 10 }, today);
    const result = projectPaymentPlans(plan, 2000, [], true);
    expect(result.monthlyRate).toBeCloseTo(10 / 12, 10);
    expect(result.scenarios[0]).toMatchObject({ totalCost: 1100, additionalCost: 100 });
    expect(result.scenarios[0]!.payments.at(-1)?.amount).toBe(91.74);
    const rows = installmentOptions({ purchaseAmount: 1000, annualRate: 0 }, today, 2000, []);
    expect(rows.every(row => row.interest === 0 && row.totalCost === 1000)).toBe(true);
  });
});

describe("term estimates with a monthly rate", () => {
  it("adds the same flat interest to every payment, to the centavo", () => {
    const plan = buildPaymentPlans({ purchaseAmount: 32_000, installmentTerm: 12, monthlyRate: 2.96 }, date("2026-01-15"));

    const result = projectPaymentPlans(plan, 50_000, []);

    // 32,000 / 12 = 2,666.66 (2,666.74 last) plus 32,000 × 2.96% = 947.20 each month.
    const payments = result.scenarios[1]!.payments;
    expect(result.monthlyRate).toBe(2.96);
    expect(payments).toHaveLength(12);
    expect(payments[0]).toEqual({ date: "2026-02-15", amount: 3_613.86 });
    expect(payments[11]).toEqual({ date: "2027-01-15", amount: 3_613.94 });
    expect(result.scenarios[1]).toMatchObject({ estimated: true, totalCost: 43_366.4, additionalCost: 11_366.4 });
  });
});

describe("recommended approach", () => {
  const today = date("2026-01-15");

  it("says pay today when that keeps cash clear", () => {
    expect(recommendApproach({ purchaseAmount: 1_000 }, today, 10_000, [], null)).toMatchObject({ kind: "cash", payToday: null });
  });

  it("picks the shortest safe term, and the rate changes which one that is", () => {
    const terms = { purchaseAmount: 6_000, monthlyInflow: 1_500 };

    // 2,000 a month: Jan ends at 3,500, then 1,500, 3,000, 1,000, 2,500, and 500 after the last payment.
    expect(recommendApproach(terms, today, 2_000, [], null)).toMatchObject({
      kind: "installments", term: 3, monthlyPayment: 2_000, totalInterest: 0,
      payToday: { kind: "shortfall", date: "2026-01-15", amount: 4_000 },
      shorterTerm: { term: 1, kind: "shortfall", date: "2026-02-15", amount: 2_500 },
    });
    // At 3% a month each payment is 2,180, and the third one leaves the business 40 short.
    expect(recommendApproach({ ...terms, monthlyRate: 3 }, today, 2_000, [], null)).toMatchObject({
      kind: "installments", term: 6, monthlyPayment: 1_180, totalInterest: 1_080,
      shorterTerm: { term: 3, kind: "shortfall", date: "2026-04-15", amount: 40 },
    });
  });

  it("says wait when only waiting works, and not yet when nothing does", () => {
    expect(recommendApproach({ purchaseAmount: 100_000 }, today, 100, [], "2026-03-01")).toMatchObject({ kind: "later", date: "2026-03-01" });
    expect(recommendApproach({ purchaseAmount: 100_000 }, today, 100, [], null)).toMatchObject({
      kind: "none", shorterTerm: { term: 24, kind: "shortfall" },
    });
  });

  it("does not blame the purchase for a shortfall the bills cause anyway, and says so", () => {
    const rent = [{ nextDueDate: date("2026-01-25"), intervalDays: 0, expectedAmount: 2_000, label: "Rent" }];
    expect(recommendApproach({ purchaseAmount: 100 }, today, 1_000, rent, null)).toMatchObject({
      kind: "cash", payToday: null, billsAloneShort: { date: "2026-01-25", amount: 1_000 },
    });
  });
});
