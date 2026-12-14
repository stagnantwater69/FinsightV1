// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { todayIso } from "../../lib/dates";
import { addDays } from "../../lib/paymentCalendar";
import type { SpendingPaymentPlanComparison } from "../../lib/spendingImpactPlans";
import { PaymentPlanComparison } from "./PaymentPlanComparison";

const { post, get } = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }));
vi.mock("../../lib/api", () => ({ api: { post, get } }));
const limitedHistory = { from: "", to: "", weeks: 8, available: false, reason: "limited_history", weeksWithRecords: 2 };

const zone = "Asia/Manila";
const today = todayIso(zone);
const later = addDays(today, 32);
const month = today.slice(0, 7);
/** Every way to pay is priced up front: a 6-month estimate and paying in full in 30 days. */
const defaults = { installmentTerm: 6, laterDate: addDays(today, 30) };

const cash: SpendingPaymentPlanComparison["scenarios"][number] = {
  kind: "cash", estimated: false, totalCost: 10_000, dueToday: 10_000, fundsAfterDueToday: -500, additionalCost: 0, lowestFunds: -2_000,
  firstShortfall: { date: today, amount: 500 }, firstBelowReserve: { date: today, amount: 1_500 },
  payments: [{ date: today, amount: 10_000 }],
  months: [{ month, openingFunds: 9_500, scheduledBills: 1_500, purchasePayments: 10_000, expectedInflow: 4_500, closingFunds: 2_500, lowestFunds: -2_000 }],
  timeline: [{ date: today, funds: 9_500 }, { date: today, funds: -500 }],
};

const comparison: SpendingPaymentPlanComparison = {
  asOfDate: today, projectedThrough: later, startingFunds: 9_500, monthlyInflow: 4_500, weeklyInflow: null, minimumReserve: 1_000, suggestedLaterDate: null,
  monthlyRate: 3, recommendation: { kind: "cash", payToday: null, shorterTerm: null, billsAloneShort: null },
  scheduledBillCount: 2, recurringBillsIncluded: true, upcomingBills: [], baseline: [{ date: today, funds: 9_500 }],
  scenarios: [cash, {
    ...cash, kind: "installments", totalCost: 11_100, dueToday: 4_500, fundsAfterDueToday: 5_000, additionalCost: 1_100, lowestFunds: 850,
    firstShortfall: null, firstBelowReserve: { date: later, amount: 150 },
    payments: [{ date: today, amount: 4_500 }, { date: later, amount: 2_200 }],
  }, {
    ...cash, kind: "later", dueToday: 0, fundsAfterDueToday: 9_500, lowestFunds: 1_500, firstShortfall: null, firstBelowReserve: null,
    payments: [{ date: later, amount: 10_000 }],
  }],
};

function fill(label: RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

const payTodayOnly: SpendingPaymentPlanComparison = {
  asOfDate: today, projectedThrough: later, startingFunds: 2_500, monthlyInflow: null, weeklyInflow: null, minimumReserve: 0, suggestedLaterDate: null,
  monthlyRate: 3, recommendation: { kind: "cash", payToday: null, shorterTerm: null, billsAloneShort: null },
  scheduledBillCount: 1, recurringBillsIncluded: true, baseline: [{ date: today, funds: 2_500 }],
  upcomingBills: [{ date: addDays(today, 6), amount: 3_500, label: "Rent" }],
  scenarios: [{
    ...cash, totalCost: 500, dueToday: 500, fundsAfterDueToday: 2_000, lowestFunds: -1_500,
    firstShortfall: { date: addDays(today, 6), amount: 1_500 }, firstBelowReserve: { date: addDays(today, 6), amount: 1_500 },
    payments: [{ date: today, amount: 500 }],
  }],
};

function choose(name: RegExp) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function openIncome() {
  fireEvent.click(screen.getByText("Adjust income and cash reserve"));
}

function openFullComparison() {
  fireEvent.click(screen.getByRole("button", { name: "View full comparison" }));
  return screen.getByRole("dialog");
}

describe("Spending Impact payment plans", () => {
  beforeEach(() => {
    post.mockReset();
    get.mockReset();
    get.mockResolvedValue({ data: limitedHistory });
  });

  it("previews the chosen category and refreshes the budget when switching payment options", async () => {
    const preview = {
      dueThisMonth: 10000, dueLater: 0, before: 12000, after: 2000,
      dailyBefore: 1000, dailyAfter: 166.66, dayBasis: "operating",
      category: { name: "Equipment", before: 8000, after: -2000 }, billCoverage: "included",
    };
    post.mockResolvedValue({ data: {
      ...comparison,
      scenarios: comparison.scenarios.map((plan) => ({
        ...plan,
        budgetPreview: plan.kind === "cash" ? preview : {
          ...preview, dueThisMonth: 0, dueLater: 10000, after: 12000, dailyAfter: 1000,
          category: { name: "Equipment", before: 8000, after: 8000 },
        },
      })),
    } });
    render(<PaymentPlanComparison businessProfileId={3} purchaseAmount={10000} categoryId={5} timeZone={zone} />);
    const budget = await screen.findByRole("region", { name: "This month's budget" });
    expect(post).toHaveBeenCalledWith("/insights/spending-impact/payment-plans", expect.objectContaining({ categoryId: 5 }), expect.anything());
    expect(budget).toHaveTextContent("Equipment");
    expect(budget).toHaveTextContent("2,000.00 over");
    expect(budget).toHaveTextContent("166.66");
    choose(/^Buy later/);
    expect(screen.getByRole("region", { name: "This month's budget" })).toHaveTextContent("8,000.00 left");
    expect(screen.getByRole("region", { name: "This month's budget" })).not.toHaveTextContent("2,000.00 over");
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("shows the cash projection before opening details and lets owners inspect a day", async () => {
    post.mockResolvedValue({ data: payTodayOnly });
    render(<PaymentPlanComparison businessProfileId={3} purchaseAmount={500} timeZone={zone} />);
    await screen.findByText(/^Paying today/);
    expect(screen.getByRole("img", { name: /^Pay today: lowest/ }).closest("details")).toBeNull();
    const cursor = screen.getByRole("slider", { name: "Explore projected cash" });
    fireEvent.change(cursor, { target: { value: "0" } });
    expect(cursor.getAttribute("aria-valuetext")).toContain("Without buying");
  });

  it("does not claim bills are covered when scheduled bills are missing", async () => {
    post.mockResolvedValue({ data: {
      ...payTodayOnly, recurringBillsIncluded: false, scheduledBillCount: 0, upcomingBills: [],
      scenarios: [{ ...cash, dueToday: 500, fundsAfterDueToday: 2000, lowestFunds: 2000,
        firstShortfall: null, firstBelowReserve: null, timeline: [] }],
    } });
    render(<PaymentPlanComparison businessProfileId={3} purchaseAmount={500} timeZone={zone} />);
    expect(await screen.findByText(/Scheduled bills are missing/)).toBeVisible();
    expect(screen.queryByText(/No scheduled bills are due/)).not.toBeInTheDocument();
    expect(screen.getByText("Daily balances are unavailable.")).toBeVisible();
    expect(screen.queryByText("Recommended")).not.toBeInTheDocument();
  });

  it("keeps the monthly table in the full comparison, open for a single plan", async () => {
    post.mockResolvedValue({ data: payTodayOnly });
    render(<PaymentPlanComparison businessProfileId={3} purchaseAmount={500} timeZone={zone} />);
    await screen.findByText(/^Paying today/);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    const report = openFullComparison();
    const ledger = within(report).getByRole("table", { name: "Pay today monthly breakdown" });
    expect(ledger).toBeVisible();
    expect(within(ledger).getByRole("columnheader", { name: "Closing funds" })).toBeInTheDocument();
    expect(ledger.querySelector('time[datetime="' + today + '"]')).toBeVisible();
  });

  it("shows what paying today leaves from the price alone", async () => {
    post.mockResolvedValue({ data: payTodayOnly });
    render(<PaymentPlanComparison businessProfileId={3} purchaseAmount={500} timeZone={zone} />);

    expect(await screen.findByText(/^Paying today leaves ₱2,000\.00, but you would be ₱1,500\.00 short on .+, when Rent \(₱3,500\.00\) is due\.$/)).toBeVisible();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/insights/spending-impact/payment-plans", {
      businessProfileId: 3, purchaseAmount: 500, monthlyRate: 3, ...defaults,
    }, { signal: expect.any(AbortSignal) });
    expect(screen.getByText("Uses your recorded cash of ₱2,500.00 and 1 scheduled bill. Future sales are not counted.")).toBeVisible();
    const payToday = screen.getByRole("button", { name: /^Pay today/ });
    expect(payToday).toHaveAttribute("aria-pressed", "true");
    expect(payToday).toHaveTextContent(/Short on/);
    expect(screen.getByRole("img", { name: /^Pay today: lowest / })).toBeVisible();
    // One marker sits right above the bill where the cash runs out.
    const marker = screen.getByText((_, element) => element?.textContent === "Short by ₱1,500.00 on this date" && element.tagName === "SPAN");
    expect(marker.nextElementSibling).toHaveTextContent("Rent");
  });

  it("shows exact monthly payments and total interest before choosing a term", async () => {
    post.mockResolvedValue({ data: payTodayOnly });
    render(<PaymentPlanComparison businessProfileId={3} purchaseAmount={500} timeZone={zone} />);
    await screen.findByText(/^Paying today/);
    choose(/^Pay monthly/);
    const terms = within(screen.getByRole("group", { name: "Months to pay" }));
    expect(terms.getAllByRole("button")).toHaveLength(7);
    const three = terms.getByRole("button", { name: "3 months" });
    expect(three).toHaveTextContent("₱181.66");
    expect(three).toHaveTextContent("₱45.00");
    expect(three).toHaveAccessibleDescription("₱181.66 per month, ₱45.00 total interest");

    fill(/^Monthly interest rate/, "0");
    expect(three).toHaveAccessibleDescription("₱166.66 per month, ₱0.00 total interest");
    fill(/^Monthly interest rate/, "11");
    expect(three).not.toHaveTextContent("₱");
    expect(three).not.toHaveAccessibleDescription();
    fill(/^Monthly interest rate/, "1.5");
    expect(three).toHaveAccessibleDescription("₱174.16 per month, ₱22.50 total interest");
  });

  it("estimates monthly payments from a term, and a lender quote replaces the estimate", async () => {
    const estimate: SpendingPaymentPlanComparison = { ...payTodayOnly, scenarios: [payTodayOnly.scenarios[0]!, {
      ...payTodayOnly.scenarios[0]!, kind: "installments", estimated: true, dueToday: 0, fundsAfterDueToday: 2_500, additionalCost: 0,
      payments: [{ date: later, amount: 166.66 }, { date: later, amount: 166.66 }, { date: later, amount: 166.68 }],
    }] };
    post.mockResolvedValue({ data: payTodayOnly });
    render(<PaymentPlanComparison businessProfileId={3} purchaseAmount={500} timeZone={zone} />);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));

    post.mockResolvedValue({ data: estimate });
    choose(/^Pay monthly/);
    choose(/^3 months$/);
    const calculator = (await screen.findByText("Estimated monthly payment")).closest("section")!;
    expect(calculator).toHaveTextContent("for 3 months");
    expect(calculator).toHaveTextContent("Estimated monthly payment₱166.66");
    expect(post).toHaveBeenLastCalledWith("/insights/spending-impact/payment-plans", {
      businessProfileId: 3, purchaseAmount: 500, ...defaults, installmentTerm: 3, monthlyRate: 3,
    }, { signal: expect.any(AbortSignal) });

    choose(/^Use lender quote/);
    fill(/Installment amount/, "180");
    fill(/Number of payments/, "3");
    fill(/First payment date/, later);
    await waitFor(() => expect(post).toHaveBeenLastCalledWith("/insights/spending-impact/payment-plans", {
      businessProfileId: 3, purchaseAmount: 500, monthlyRate: 3, laterDate: defaults.laterDate,
      installment: { downPayment: 0, upfrontFee: 0, paymentAmount: 180, paymentCount: 3, firstDueDate: later },
    }, { signal: expect.any(AbortSignal) }));
    choose(/^Use estimate/);
    expect(screen.getByRole("button", { name: "3 months" })).toHaveAttribute("aria-pressed", "true");
  });

  it("counts a suggested weekly inflow only once the owner accepts it, and offers the date waiting helps", async () => {
    get.mockResolvedValue({ data: { from: "", to: "", weeks: 8, available: true, weeksWithRecords: 8, averageWeekly: 1_475, suggestedWeekly: 1_000 } });
    post.mockResolvedValue({ data: payTodayOnly });
    render(<PaymentPlanComparison businessProfileId={3} purchaseAmount={500} timeZone={zone} />);
    await screen.findByText(/^Paying today/);
    openIncome();
    expect(await screen.findByText(/^Your recorded sales, less day-to-day spending, averaged ₱1,475\.00 a week/)).toBeVisible();
    expect(get).toHaveBeenCalledWith("/insights/spending-impact/inflow-suggestion", { params: { businessProfileId: 3 }, signal: expect.any(AbortSignal) });
    expect(post).toHaveBeenCalledWith("/insights/spending-impact/payment-plans", { businessProfileId: 3, purchaseAmount: 500, monthlyRate: 3, ...defaults }, expect.anything());

    const waitDate = addDays(today, 8);
    post.mockResolvedValue({ data: { ...payTodayOnly, weeklyInflow: 900, suggestedLaterDate: waitDate } });
    fill(/^Weekly inflow/, "900");
    fireEvent.click(screen.getByRole("button", { name: "Count it in the projection" }));
    await waitFor(() => expect(post).toHaveBeenLastCalledWith("/insights/spending-impact/payment-plans", {
      businessProfileId: 3, purchaseAmount: 500, weeklyInflow: 900, monthlyRate: 3, ...defaults,
    }, expect.anything()));
    expect(await screen.findByText(/^Waiting until .+ avoids the shortfall, if the expected inflow comes in\.$/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Stop counting it" }).closest("div")).toHaveTextContent("Counting ₱900.00 coming in each week");

    fireEvent.click(screen.getByRole("button", { name: /^Compare paying on / }));
    await waitFor(() => expect(post).toHaveBeenLastCalledWith("/insights/spending-impact/payment-plans", {
      businessProfileId: 3, purchaseAmount: 500, weeklyInflow: 900, installmentTerm: 6, laterDate: waitDate, monthlyRate: 3,
    }, expect.anything()));

    fireEvent.click(screen.getByRole("button", { name: "Stop counting it" }));
    await waitFor(() => expect(post).toHaveBeenLastCalledWith("/insights/spending-impact/payment-plans", {
      businessProfileId: 3, purchaseAmount: 500, installmentTerm: 6, laterDate: waitDate, monthlyRate: 3,
    }, expect.anything()));
  });

  it("recommends a term, shows it in the calculator, and re-runs with the owner's rate", async () => {
    const shortfall = { kind: "shortfall" as const, date: addDays(today, 6), amount: 1_500 };
    const advised: SpendingPaymentPlanComparison = { ...payTodayOnly, recommendation: {
      kind: "installments", term: 6, monthlyPayment: 98.33, totalInterest: 90, payToday: shortfall, shorterTerm: { ...shortfall, term: 3 }, billsAloneShort: null,
    }, scenarios: [payTodayOnly.scenarios[0]!, {
      ...payTodayOnly.scenarios[0]!, kind: "installments", estimated: true, dueToday: 0, fundsAfterDueToday: 2_500, additionalCost: 90,
      payments: Array.from({ length: 6 }, () => ({ date: later, amount: 98.33 })),
    }] };
    post.mockResolvedValue({ data: advised });
    render(<PaymentPlanComparison businessProfileId={3} purchaseAmount={500} timeZone={zone} />);

    const card = (await screen.findByRole("heading", { name: "Pay over 6 months" })).closest("section")!;
    expect(card).toHaveTextContent("About ₱98.33 a month, with ₱90.00 in interest at 3% a month.");
    expect(within(card).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.queryByLabelText(/^Monthly interest rate/)).not.toBeInTheDocument();

    fireEvent.click(within(card).getByRole("button", { name: "Show this plan" }));
    expect(post).toHaveBeenLastCalledWith("/insights/spending-impact/payment-plans", {
      businessProfileId: 3, purchaseAmount: 500, monthlyRate: 3, ...defaults,
    }, expect.anything());
    const calculator = (await screen.findByText("Estimated monthly payment")).closest("section")!;
    expect(calculator).toHaveTextContent("for 6 months");
    expect(calculator).toHaveTextContent("Total interest₱90.00");
    expect(screen.getByRole("button", { name: "6 months" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /^Pay monthly/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(card).queryByRole("button", { name: "Show this plan" })).not.toBeInTheDocument();

    fill(/^Monthly interest rate/, "12");
    expect(screen.getByText("Enter a rate from 0 to 10%, with up to two decimal places.")).toBeVisible();
    expect(screen.queryByText("Estimated monthly payment")).not.toBeInTheDocument();
    const rate = screen.getByLabelText(/^Monthly interest rate/);
    rate.focus();
    fill(/^Monthly interest rate/, "1.5");
    await waitFor(() => expect(post).toHaveBeenLastCalledWith("/insights/spending-impact/payment-plans", {
      businessProfileId: 3, purchaseAmount: 500, ...defaults, monthlyRate: 1.5,
    }, expect.anything()));
    expect(await screen.findByText("Estimated monthly payment")).toBeVisible();
    expect(rate).toHaveFocus();
  });

  it("says when there is too little history to suggest anything", async () => {
    post.mockResolvedValue({ data: payTodayOnly });
    render(<PaymentPlanComparison businessProfileId={3} purchaseAmount={500} timeZone={zone} />);
    openIncome();
    expect(await screen.findByText(/^Only 2 of the last 8 weeks have records/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Count it in the projection" })).not.toBeInTheDocument();
  });

  it("asks for a price before checking anything", () => {
    render(<PaymentPlanComparison businessProfileId={3} purchaseAmount="" timeZone={zone} />);
    expect(screen.getByText("Enter the planned amount above to see what paying for it leaves.")).toBeVisible();
    expect(post).not.toHaveBeenCalled();
  });

  it("compares the current price and entered quote and shows the projected details", async () => {
    post.mockResolvedValue({ data: comparison });
    render(<PaymentPlanComparison businessProfileId={3} purchaseAmount={10_000} timeZone={zone} />);
    choose(/^Buy later/);
    fill(/Later payment date/, later);
    openIncome();
    fill(/Expected monthly inflow/, "4500");
    fill(/Minimum cash reserve/, "1000");
    choose(/^Pay monthly/);
    choose(/^Use lender quote/);
    fill(/Down payment/, "2000");
    fill(/Upfront fee/, "300");
    fill(/Installment amount/, "2200");
    fill(/Number of payments/, "4");
    fill(/First payment date/, today);

    await screen.findByText("Quoted monthly payment");
    choose(/^Pay today/);
    expect(await screen.findByRole("img", { name: /^Pay today: lowest / })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /^Buy later/ }));
    expect(screen.getByRole("button", { name: /^Buy later/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("img", { name: /^Buy later: lowest / })).toBeVisible();
    // Each card shows its own figures, so the three can be compared without opening anything.
    const ways = screen.getByRole("group", { name: "Ways to pay" });
    expect(within(ways).getByRole("button", { name: /^Pay monthly/ })).toHaveTextContent("+₱1,100.00 extra");
    expect(within(ways).getByRole("button", { name: /^Buy later/ })).toHaveTextContent("No shortage");
    expect(post).toHaveBeenLastCalledWith("/insights/spending-impact/payment-plans", {
      businessProfileId: 3, purchaseAmount: 10_000,
      installment: { downPayment: 2_000, upfrontFee: 300, paymentAmount: 2_200, paymentCount: 4, firstDueDate: today },
      laterDate: later, monthlyInflow: 4_500, minimumReserve: 1_000, monthlyRate: 3,
    }, { signal: expect.any(AbortSignal) });
    // The dialog opens on the plan being viewed, compares all three by month, and shows one plan's table at a time.
    const report = openFullComparison();
    expect(within(report).getByRole("heading", { name: "Buy later · month by month" })).toBeVisible();
    expect(within(report).getByRole("img", { name: /^Cash at each month end\. Pay today lowest month end ₱2,500\.00/ })).toBeInTheDocument();
    expect(within(report).getAllByRole("table")).toHaveLength(1);
    const reportWays = within(report).getByRole("group", { name: "Ways to pay" });
    fireEvent.click(within(reportWays).getByRole("button", { name: /^Pay today/ }));
    expect(within(report).getByRole("heading", { name: "Pay today · month by month" }).closest("article"))
      .toHaveTextContent(/First cash shortfall on .+ by ₱500\.00/);
    fireEvent.click(within(reportWays).getByRole("button", { name: /^Pay monthly/ }));
    const installmentCard = within(report).getByRole("heading", { name: "Pay monthly · month by month" }).closest("article")!;
    expect(within(reportWays).getByRole("button", { name: /^Pay monthly/ })).toHaveTextContent("+₱1,100.00 extra");
    expect(installmentCard).toHaveTextContent("Costs ₱1,100.00 more than paying today.");
    expect(installmentCard).toHaveTextContent(/First below reserve on .+ by ₱150\.00/);
    expect(within(installmentCard).getByRole("table", { name: "Pay monthly monthly breakdown" })).toBeVisible();
  });

  it("rejects invalid quotes and can request a later-date comparison alone", async () => {
    post.mockResolvedValue({ data: comparison });
    render(<PaymentPlanComparison businessProfileId={3} purchaseAmount={10_000} timeZone={zone} />);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    choose(/^Pay monthly/);
    choose(/^Use lender quote/);
    fill(/Installment amount/, "100");
    fill(/Number of payments/, "25");
    fill(/First payment date/, addDays(today, -1));

    expect(screen.getByText("Enter a whole number from 1 to 24.")).toBeVisible();
    expect(screen.getByText("Choose today or a future date.")).toBeVisible();
    expect(post).toHaveBeenCalledTimes(1);

    choose(/^Buy later/);
    fill(/Later payment date/, later);
    await waitFor(() => expect(post).toHaveBeenCalledWith("/insights/spending-impact/payment-plans", {
      businessProfileId: 3, purchaseAmount: 10_000, installmentTerm: 6, laterDate: later, monthlyRate: 3,
    }, { signal: expect.any(AbortSignal) }));
  });

  it.each(["purchase amount", "business"])("ignores an in-flight comparison after the %s changes", async (change) => {
    let resolve!: (result: { data: SpendingPaymentPlanComparison }) => void;
    post.mockReturnValue(new Promise((finish) => { resolve = finish; }));
    const { rerender } = render(<PaymentPlanComparison businessProfileId={3} purchaseAmount={10_000} timeZone={zone} />);

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("status")).toHaveTextContent("Checking your cash and scheduled bills.");
    rerender(<PaymentPlanComparison businessProfileId={change === "business" ? 4 : 3}
      purchaseAmount={change === "purchase amount" ? 9_000 : 10_000} timeZone={zone} />);

    expect(post.mock.calls[0]?.[2]?.signal.aborted).toBe(true);
    await act(async () => { resolve({ data: comparison }); });
    expect(screen.queryByText(/^Paying today/)).not.toBeInTheDocument();
  });
});
