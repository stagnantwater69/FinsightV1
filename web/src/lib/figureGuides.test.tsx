// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FinancialPositionGuide, MarkMonthGuide } from "./figureGuides";
import type { FinancialPosition } from "./types";

function position(basis: Partial<FinancialPosition["monthlyExpenseBasis"]>, estimate: number | null = 30000): FinancialPosition {
  return {
    asOfDate: "2026-12-07",
    availableFunds: {
      calculatedAmount: 62500,
      baselineAmount: 50000,
      baselineAt: "2026-11-01T00:00:00.000Z",
      baselineDate: "2026-11-01",
      confirmedSalesAdded: 18000,
      confirmedExpensesDeducted: 5500,
      confirmedSalesRecordCount: 7,
      confirmedExpenseRecordCount: 3,
      asOfDate: "2026-12-07",
    },
    monthlyExpenseBasis: {
      amount: 30000,
      source: "owner_estimate",
      sourceMonth: null,
      ownerEstimate: 30000,
      recordsCompleteThroughMonth: null,
      recordsCompleteThroughConfirmedAt: null,
      eligibleRecordCount: 0,
      ...basis,
    },
    previousMonth: { month: "2026-11", recordedAmount: 5500, recordCount: 3, awaitingReviewCount: 0, missingBills: [] },
    ownerEstimate: { amount: estimate, sourceMonth: null },
    estimateCandidate: null,
  } as FinancialPosition;
}

describe("FinancialPositionGuide", () => {
  it("shows the available-funds sum in the owner's own numbers", () => {
    render(<FinancialPositionGuide position={position({})} />);
    expect(screen.queryByText("Funds you added")).toBeNull();
    expect(screen.getByText("Sales · 7 reviewed")).toBeInTheDocument();
    expect(screen.getByText("Expenses · 3 reviewed")).toBeInTheDocument();
    for (const amount of ["50,000", "18,000", "5,500", "62,500"]) {
      expect(screen.getAllByText(new RegExp(amount)).length).toBeGreaterThan(0);
    }
  });

  it("shows funds added separately from customer sales", () => {
    const data = position({});
    data.availableFunds.ownerFundsAdded = 1250;
    data.availableFunds.calculatedAmount = 63750;
    render(<FinancialPositionGuide position={data} />);
    expect(screen.getByText("Funds you added").parentElement).toHaveTextContent("1,250");
    expect(screen.getByText("Sales · 7 reviewed").parentElement).toHaveTextContent("18,000");
    expect(screen.getByText(/63,750/)).toBeInTheDocument();
  });

  it("names where monthly expenses came from", () => {
    const { rerender } = render(<FinancialPositionGuide position={position({})} />);
    expect(screen.getByText(/Is Nov.* marked complete\?/)).toBeInTheDocument();
    // The answer that applies now is the one announced as this month's.
    expect(screen.getByText("(this month)", { exact: false }).parentElement).toHaveTextContent("Your starting estimate");

    rerender(<FinancialPositionGuide position={position({ source: "previous_complete_month", sourceMonth: "2026-11" })} />);
    expect(screen.getByText(/Nov.*\(marked complete\)/)).toBeInTheDocument();
    expect(screen.getByText("(this month)", { exact: false }).parentElement).toHaveTextContent(/Nov.*confirmed expenses/);

    rerender(<FinancialPositionGuide position={position({}, null)} />);
    expect(screen.getByText("Not set")).toBeInTheDocument();
  });
});

describe("MarkMonthGuide", () => {
  it("shows what marking last month changes, before it is marked", () => {
    render(<MarkMonthGuide position={position({})} marked={false} />);
    expect(screen.getByText("Now").nextElementSibling).toHaveTextContent("30,000");
    expect(screen.getByText(/After marking · Nov.*, 3 records/).nextElementSibling).toHaveTextContent("5,500");
    expect(screen.getByText(/Enter every Nov.* expense\./)).toBeInTheDocument();
  });

  it("shows what removing the mark goes back to", () => {
    const { rerender } = render(
      <MarkMonthGuide position={position({ amount: 5500, source: "previous_complete_month", sourceMonth: "2026-11" })} marked />,
    );
    expect(screen.getByText(/Nov.*'s confirmed expenses/).nextElementSibling).toHaveTextContent("5,500");
    expect(screen.getByText("Starting estimate").nextElementSibling).toHaveTextContent("30,000");

    rerender(<MarkMonthGuide position={position({ amount: 5500, source: "previous_complete_month" }, null)} marked />);
    expect(screen.getByText("Starting estimate").nextElementSibling).toHaveTextContent("Not set");
  });
});
