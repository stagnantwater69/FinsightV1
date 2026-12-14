import { describe, expect, it } from "vitest";
import { inflowSuggestionText, installmentNote, laterDateText, payTodaySummary, projectionBasis, recommendationText } from "./payTodaySummary";
import type { SpendingPaymentPlanComparison } from "./spendingImpactPlans";

const day = (date: string) => date;
const cash: SpendingPaymentPlanComparison["scenarios"][number] = {
  kind: "cash", estimated: false, totalCost: 500, dueToday: 500, fundsAfterDueToday: 2_000, additionalCost: 0, lowestFunds: 1_200,
  firstShortfall: null, firstBelowReserve: null, payments: [], months: [], timeline: [],
};
const base: SpendingPaymentPlanComparison = {
  asOfDate: "2026-12-12", projectedThrough: "2027-02-28", startingFunds: 2_500, monthlyInflow: null, weeklyInflow: null, minimumReserve: 0, suggestedLaterDate: null,
  monthlyRate: 3, recommendation: { kind: "cash", payToday: null, shorterTerm: null, billsAloneShort: null },
  scheduledBillCount: 0, recurringBillsIncluded: true, upcomingBills: [], baseline: [], scenarios: [cash],
};

describe("payTodaySummary", () => {
  it("says when the price is more than the recorded cash", () => {
    expect(payTodaySummary({ ...base, scenarios: [{ ...cash, fundsAfterDueToday: -300 }] }, day))
      .toBe("Paying today needs ₱300.00 more than the ₱2,500.00 you have recorded.");
  });

  it("names the bills due on the day the cash runs short", () => {
    const short = { ...cash, firstShortfall: { date: "2026-12-18", amount: 1_500 } };
    const bill = { date: "2026-12-18", amount: 3_500, label: "Rent" };
    expect(payTodaySummary({ ...base, upcomingBills: [bill], scenarios: [short] }, day))
      .toBe("Paying today leaves ₱2,000.00, but you would be ₱1,500.00 short on 2026-12-18, when Rent (₱3,500.00) is due.");
    expect(payTodaySummary({ ...base, upcomingBills: [bill, { ...bill, label: "Power" }, { ...bill, label: "Water" }], scenarios: [short] }, day))
      .toBe("Paying today leaves ₱2,000.00, but you would be ₱1,500.00 short on 2026-12-18, when Rent and 2 more bills are due.");
    expect(payTodaySummary({ ...base, scenarios: [short] }, day))
      .toBe("Paying today leaves ₱2,000.00, but you would be ₱1,500.00 short on 2026-12-18.");
  });

  it("warns about the reserve only when one is set", () => {
    const below = { ...cash, firstBelowReserve: { date: "2026-12-20", amount: 300 } };
    expect(payTodaySummary({ ...base, minimumReserve: 1_500, scenarios: [below] }, day))
      .toBe("Paying today leaves ₱2,000.00. It stays above zero but drops ₱300.00 below your ₱1,500.00 reserve on 2026-12-20.");
    expect(payTodaySummary({ ...base, scenarios: [below] }, day))
      .toBe("Paying today leaves ₱2,000.00. No scheduled bills are due through 2027-02-28.");
  });

  it("gives the lowest point when every bill is covered", () => {
    expect(payTodaySummary({ ...base, scheduledBillCount: 3 }, day))
      .toBe("Paying today leaves ₱2,000.00. After 3 scheduled bills, your cash stays at ₱1,200.00 or more through 2027-02-28.");
  });
});

describe("projectionBasis", () => {
  it("says what was counted and what was not", () => {
    expect(projectionBasis({ ...base, scheduledBillCount: 1 }))
      .toBe("Uses your recorded cash of ₱2,500.00 and 1 scheduled bill. Future sales are not counted.");
    expect(projectionBasis({ ...base, recurringBillsIncluded: false, monthlyInflow: 4_000 }))
      .toBe("Uses your recorded cash of ₱2,500.00. Scheduled bills are not included. Adds ₱4,000.00 expected inflow at each month end.");
    expect(projectionBasis({ ...base, weeklyInflow: 1_000 }))
      .toBe("Uses your recorded cash of ₱2,500.00 and 0 scheduled bills. Counts ₱1,000.00 coming in each week.");
  });
});

describe("installmentNote", () => {
  const plan = { ...cash, kind: "installments" as const, dueToday: 0, payments: [
    { date: "2027-01-12", amount: 333.33 }, { date: "2027-02-12", amount: 333.33 }, { date: "2027-03-12", amount: 333.35 },
  ] };

  it("calls a term split an estimate, with or without interest", () => {
    expect(installmentNote({ ...plan, estimated: true })).toBe(
      "About ₱333.33 a month for 3 months, no interest counted. An estimate: the lender's quote may differ.",
    );
    expect(installmentNote({ ...plan, estimated: true, additionalCost: 90 })).toBe(
      "About ₱333.33 a month for 3 months, ₱90.00 in interest. An estimate: the lender's quote may differ.",
    );
  });

  it("gives a lender quote's extra cost against paying today", () => {
    expect(installmentNote({ ...plan, additionalCost: 1_100 })).toBe("Costs ₱1,100.00 more than paying today.");
    expect(installmentNote({ ...plan, additionalCost: -50 })).toBe("Costs ₱50.00 less than paying today.");
    expect(installmentNote({ ...plan, additionalCost: 0 })).toBe("Costs the same as paying today.");
    expect(installmentNote(cash)).toBeNull();
  });
});

describe("inflow suggestion and waiting", () => {
  const range = { from: "2026-10-17", to: "2026-12-11", weeks: 8 };

  it("explains the suggestion, or why there is none", () => {
    expect(inflowSuggestionText({ ...range, available: true, weeksWithRecords: 8, averageWeekly: 1_475, suggestedWeekly: 1_000 })).toBe(
      "Your recorded sales, less day-to-day spending, averaged ₱1,475.00 a week over the last 8 weeks. A low week was about ₱1,000.00, so that is the suggestion.",
    );
    expect(inflowSuggestionText({ ...range, available: false, reason: "limited_history", weeksWithRecords: 3 })).toBe(
      "Only 3 of the last 8 weeks have records, too few to estimate future sales.",
    );
    expect(inflowSuggestionText({ ...range, available: false, reason: "no_net_inflow", weeksWithRecords: 8, averageWeekly: -50 })).toBe(
      "Over the last 8 weeks, day-to-day spending used up what sales brought in, so no weekly inflow is suggested.",
    );
  });

  it("offers waiting only when the server found a date", () => {
    expect(laterDateText(base, day)).toBeNull();
    expect(laterDateText({ ...base, suggestedLaterDate: "2026-12-28" }, day))
      .toBe("Waiting until 2026-12-28 avoids the shortfall, if the expected inflow comes in.");
  });
});

describe("recommendationText", () => {
  const none = { payToday: null, shorterTerm: null, billsAloneShort: null };
  const short = { kind: "shortfall" as const, date: "2027-01-15", amount: 400 };

  it("recommends paying today when it causes no problem", () => {
    expect(recommendationText({ ...base, recommendation: { kind: "cash", ...none } }, day))
      .toEqual({ title: "Pay today", body: "Paying in full now keeps your cash above zero for the next 60 days.", reasons: [], billsFirst: false });
  });

  it("never calls paying today safe when the bills alone already run short", () => {
    const text = recommendationText({ ...base, recommendation: { kind: "cash", ...none, billsAloneShort: { date: "2026-12-12", amount: 33_105.86 } } }, day);
    expect(text.billsFirst).toBe(true);
    expect(text.title).toBe("Your bills come first");
    expect(text.body).toBe("Your scheduled bills alone run ₱33,105.86 short on 2026-12-12, with or without this purchase. Buying it today does not bring that sooner, but it leaves less to cover them.");
    expect(text.body).not.toMatch(/above zero/);
  });

  it("names the shortest safe term and why shorter ones fail", () => {
    const text = recommendationText({ ...base, monthlyRate: 3, recommendation: {
      kind: "installments", term: 6, monthlyPayment: 98.33, totalInterest: 90, payToday: short, shorterTerm: { ...short, term: 3 }, billsAloneShort: null,
    } }, day);
    expect(text.title).toBe("Pay over 6 months");
    expect(text.body).toBe("About ₱98.33 a month, with ₱90.00 in interest at 3% a month. It is the shortest plan that keeps your cash above zero.");
    expect(text.reasons).toHaveLength(2);
  });

  it("suggests waiting, or says no plan works", () => {
    expect(recommendationText({ ...base, recommendation: { kind: "later", date: "2027-01-20", ...none, payToday: short } }, day).title)
      .toBe("Wait until 2027-01-20");
    const notYet = recommendationText({ ...base, recommendation: { kind: "none", ...none, payToday: short, shorterTerm: { ...short, term: 24 } } }, day);
    expect(notYet.title).toBe("Not yet");
    expect(notYet.body).toMatch(/^Even over 24 months, .+Try a smaller amount, or count the sales you expect\.$/);
  });
});
