// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FinancialPositionGuide } from "./figureGuides";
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

  it("explains the forecast without the manual confirmation flow", () => {
    render(<FinancialPositionGuide position={position({})} />);
    expect(screen.getByText(/unpaid scheduled bills/)).toBeVisible();
    expect(screen.getByText(/Missing records can make/)).toBeVisible();
    expect(screen.queryByText(/mark.*complete/i)).toBeNull();
  });
});
