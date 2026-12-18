// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { todayIso } from "../../lib/dates";
import { addDays } from "../../lib/paymentCalendar";
import type { SpendingPaymentPlanComparison } from "../../lib/spendingImpactPlans";
import { PaymentPlanComparison } from "./PaymentPlanComparison";

const { post, askInNewChat } = vi.hoisted(() => ({ post: vi.fn(), askInNewChat: vi.fn() }));
vi.mock("../../context/AiChatContext", () => ({ useAiChat: () => ({ askInNewChat }) }));
vi.mock("../../lib/api", () => ({ api: { post } }));

const zone = "Asia/Manila";
const today = todayIso(zone);
const later = addDays(today, 32);
const month = today.slice(0, 7);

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
  installmentOptions: ([1, 3, 6, 9, 12, 18, 24] as const).map(term => ({
    term, firstDue: later, lastDue: later, monthlyPayment: 12000 / term + 360,
    lastPayment: 12000 / term + 360, totalCost: 12000 + term * 360, interest: term * 360,
    lowestFunds: -100, firstShortfall: { date: later, amount: 100 }, firstBelowReserve: null,
  })),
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

describe("Spending Impact payment plans", () => {
  beforeEach(() => {
    post.mockReset();
    askInNewChat.mockClear();
  });

  it("sends the selected pair once, with the price and rate, without opening a local dialog", async () => {
    post.mockResolvedValue({ data: comparison });
    render(<PaymentPlanComparison purchaseAmount={12000} businessProfileId={1} />);
    const compare = await screen.findByRole("button", { name: "Compare the trade-offs" });
    expect(screen.getByText(/Going from 6 months to 12 months/)).toHaveTextContent("₱2,160.00 more");
    fill(/Second term/, "24");
    expect(screen.getByText(/Going from 6 months to 24 months/)).toHaveTextContent("₱6,480.00 more");
    expect(askInNewChat).not.toHaveBeenCalled();
    fireEvent.click(compare);
    expect(askInNewChat).toHaveBeenCalledExactlyOnceWith("Spending Impact",
      "Compare 6 and 24 months for ₱12,000.00 at 3% monthly flat interest.");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("shows every term in one request and hides the chat shortcut for an invalid rate", async () => {
    post.mockResolvedValue({ data: comparison });
    const { container } = render(<PaymentPlanComparison purchaseAmount={12000} businessProfileId={1} />);
    expect(await screen.findByRole("heading", { name: "24 months" })).toBeVisible();
    expect(screen.getAllByRole("listitem")).toHaveLength(7);
    expect(screen.getByText("₱2,360.00")).toBeVisible();
    expect(screen.getAllByText(/Shortfall on/)).toHaveLength(7);
    expect(container.querySelector("details, dialog")).toBeNull();
    expect(screen.queryByText(/Pay today|Pay later/i)).toBeNull();
    expect(post).toHaveBeenCalledExactlyOnceWith("/insights/spending-impact/payment-plans",
      { purchaseAmount: 12000, businessProfileId: 1, installmentTerm: 24, monthlyRate: 3, includeInstallmentOptions: true },
      expect.objectContaining({ signal: expect.anything() }));
    fill(/Monthly interest/, "11");
    expect(screen.queryByRole("button", { name: "Compare the trade-offs" })).toBeNull();
    expect(screen.queryByText("24 months")).toBeNull();
    fill(/Monthly interest/, "0");
    await waitFor(() => expect(post).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ monthlyRate: 0 }), expect.anything()));
  });

  it("uses one rate at a time and revalidates the same input when the period changes", async () => {
    post.mockResolvedValue({ data: comparison });
    render(<PaymentPlanComparison purchaseAmount={12000} businessProfileId={1} />);
    expect(screen.getByRole("radio", { name: "Monthly" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "Yearly" }));
    expect(screen.getByLabelText("Yearly interest (%)")).toHaveValue("3");
    fill(/Yearly interest/, "12");
    expect(screen.getByText(/1% monthly/)).toBeVisible();
    fireEvent.click(await screen.findByRole("button", { name: "Compare the trade-offs" }));
    expect(askInNewChat).toHaveBeenCalledExactlyOnceWith("Spending Impact",
      "Compare 6 and 12 months for ₱12,000.00 at 12% yearly flat interest.");
    expect(post.mock.calls.at(-1)![1]).toEqual({
      businessProfileId: 1, purchaseAmount: 12000, includeInstallmentOptions: true, installmentTerm: 24, annualRate: 12,
    });
    fireEvent.click(screen.getByRole("radio", { name: "Monthly" }));
    expect(screen.getByText(/rate from 0 to 10%/)).toBeVisible();
    expect(screen.queryByText("24 months")).toBeNull();
  });

  it("shows budget information inline", async () => {
    post.mockResolvedValue({ data: { ...comparison, scenarios: [{ ...comparison.scenarios[1], estimated: true,
      budgetPreview: { before: 2000, after: 2000, dueThisMonth: 0, dailyBefore: null, dailyAfter: null, category: null } }] } });
    render(<PaymentPlanComparison purchaseAmount={10000} businessProfileId={1} />);
    await screen.findByText("This month's budget");
    expect(screen.queryByText(/Cash flow|Lender quote/)).toBeNull();
  });

  it("does not request a projection without a valid price", () => {
    render(<PaymentPlanComparison purchaseAmount="" businessProfileId={1} />);
    expect(screen.getByText(/Enter the price/)).toBeVisible();
    expect(post).not.toHaveBeenCalled();
  });
});
