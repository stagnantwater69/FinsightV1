import { describe, expect, it } from "vitest";
import { EVIDENCE_HEADER, periodPhrase, promoteEvidence, STARTER_TEXT, starterSignalOf } from "../../src/lib/askStarters";
import { extractQuestionPeriod } from "../../src/lib/questionPeriod";
import type { PeriodSelection } from "../../src/lib/reportingPeriod";

const today = new Date(Date.UTC(2026, 11, 8));

describe("starter templates", () => {
  it("recognises every starter it builds, and nothing the owner might type", () => {
    const built: [string, string][] = [
      ...Object.entries(STARTER_TEXT).filter(([, v]) => typeof v === "string") as [string, string][],
      ["category-rise", STARTER_TEXT.categoryRise("Stock", "")],
      ["category-rise", STARTER_TEXT.categoryRise("Stock", "this week")],
      ["unusual-expenses", STARTER_TEXT.unusualExpenses("in March 2026")],
      ["overdue-payment", STARTER_TEXT.overduePayment("Water")],
      ["upcoming-payment", STARTER_TEXT.upcomingPayment("₱5,000", "Rent")],
      ["upcoming-payment", STARTER_TEXT.upcomingPayment("₱5,000.40", "Rent")],
    ];
    for (const [signal, text] of built) expect(starterSignalOf(text), text).toBe(signal);
    for (const typed of ["Why did my expenses increase?", "Which flagged expense should I check first? And why?", "What if I pay ₱5,000 for rent tomorrow?"]) {
      expect(starterSignalOf(typed), typed).toBeNull();
    }
  });

  it("names the page's period in words the chat reads back as that period", () => {
    const selections: PeriodSelection[] = [
      { kind: "week" },
      { kind: "all" },
      { kind: "month", month: "2026-12" },
      { kind: "month", month: "2026-03" },
    ];
    for (const selection of selections) {
      const question = STARTER_TEXT.categoryRise("Stock", periodPhrase(selection, today));
      expect(extractQuestionPeriod(question, today)?.selection, question).toEqual(selection);
      expect(starterSignalOf(question)).toBe("category-rise");
    }
    expect(periodPhrase({ kind: "rolling", days: 30 }, today)).toBe("");
    expect(periodPhrase(undefined, today)).toBe("");
  });

  it("moves the answering block to the front and keeps the rest in order", () => {
    const blocks = [["", "=== SNAPSHOT ==="], ["", "=== BUDGET TARGET (this month to date) ===", "x"], ["", "=== OTHER ==="]];
    expect(promoteEvidence(blocks, EVIDENCE_HEADER["budget-over"]).map((b) => b[1])).toEqual([
      "=== BUDGET TARGET (this month to date) ===", "=== SNAPSHOT ===", "=== OTHER ===",
    ]);
    expect(promoteEvidence(blocks, null)).toBe(blocks);
    expect(promoteEvidence(blocks, "=== MISSING ===")).toBe(blocks);
  });
});
