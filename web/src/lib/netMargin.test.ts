import { describe, expect, it } from "vitest";
import { EMPTY_MARGIN_DRAFT, marginAdvice, marginQuestion, marginResult, readMarginDraft } from "./netMargin";

const total = (costOfGoods: string) => ({ ...EMPTY_MARGIN_DRAFT, costOfGoods });
const perItem = (units: string, costPerItem: string) => ({ ...EMPTY_MARGIN_DRAFT, mode: "item" as const, units, costPerItem });

describe("marginResult", () => {
  it("computes the panel's example: 30,000 sales, 33,000 expenses, 18,000 cost of goods", () => {
    const result = marginResult(30_000, 33_000, total("18000"))!;
    expect(result.grossMargin).toBe(40);
    expect(result.grossProfit).toBe(12_000);
    expect(result.otherCosts).toBe(15_000);
    expect(result.breakEvenSales).toBe(37_500);
    expect(result.diagnosis).toBe("other-costs");
    expect(result.perItem).toBeNull();
  });

  it("works per item: average price, profit per item and items to break even", () => {
    const result = marginResult(30_000, 33_000, perItem("300", "60"))!;
    expect(result.costOfGoods).toBe(18_000);
    expect(result.perItem).toEqual({ units: 300, averagePrice: 100, costPerItem: 60, profitPerItem: 40, breakEvenUnits: 375 });
    expect(marginAdvice(result).body).toContain("you would need to sell 375 items to cover them, 75 items more than this period");
  });

  it("points at the price or cost per item when each sale loses money", () => {
    const result = marginResult(30_000, 33_000, perItem("300", "120"))!;
    expect(result.diagnosis).toBe("per-item");
    expect(result.perItem!.breakEvenUnits).toBeNull();
    expect(marginAdvice(result).title).toBe("Fix the price or the cost per item first");
    expect(marginAdvice(result).body).toContain("selling more loses more");
  });

  it("says the costs are covered when gross profit pays the other costs", () => {
    expect(marginResult(50_000, 30_000, total("20000"))!.diagnosis).toBe("covered");
  });

  it("needs sales, and waits for every per-item field", () => {
    expect(marginResult(0, 5_000, total("100"))).toBeNull();
    expect(marginResult(30_000, 33_000, total(""))).toBeNull();
    expect(marginResult(30_000, 33_000, perItem("300", ""))).toBeNull();
    expect(marginResult(30_000, 33_000, total("0"))!.grossMargin).toBe(100);
  });

  it("counts every recorded expense as other costs when the goods cost more than all of them", () => {
    const result = marginResult(30_000, 3_000, perItem("300", "95"))!;
    expect(result.costExceedsExpenses).toBe(true);
    expect(result.otherCosts).toBe(3_000);
    expect(result.diagnosis).toBe("other-costs");
    expect(result.perItem!.breakEvenUnits).toBe(600);
  });
});

describe("readMarginDraft", () => {
  it("rejects bad numbers only in the mode being used", () => {
    expect(readMarginDraft(total("12.345")).errors.costOfGoods).toBeDefined();
    expect(readMarginDraft(perItem("2.5", "10")).errors.units).toBeDefined();
    expect(readMarginDraft(perItem("0", "10")).errors.units).toBeDefined();
    expect(readMarginDraft({ ...perItem("3", "10"), costOfGoods: "abc" }).errors).toEqual({});
  });
});

describe("marginQuestion", () => {
  it("asks about Net and hands over the owner's entries as theirs", () => {
    const question = marginQuestion("this month", marginResult(30_000, 33_000, perItem("300", "60")));
    expect(question).toMatch(/\bNet\b/);
    expect(question).toBe(
      "How can I improve my Net this month? I entered 300 items sold at a cost of ₱60.00 each, so my average selling price is ₱100.00 and my cost of goods sold is ₱18,000.00. That is a 40.0% gross margin, with ₱15,000.00 in other costs. I would need to sell 375 items to break even. Should I lower my fixed costs or my cost per item?",
    );
    expect(marginQuestion("this week", null)).toBe("How can I improve my Net this week?");
  });
});
