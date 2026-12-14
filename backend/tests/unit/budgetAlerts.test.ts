import { describe, expect, it } from "vitest";
import { budgetAlertCandidates, type AlertSnapshot } from "../../src/lib/budgetAlertRules";

const preferences = { thresholds: [75, 90, 100], forecast: false, bills: false, categories: false };
const snapshot: AlertSnapshot = {
  total: { budget: 100, spent: 95, projected: 120 },
  categories: [{ categoryId: 7, name: "Ingredients", budget: 20, spent: 20, projected: 20 }],
  availability: { status: "ready", billCoverage: "included", billsTotal: 8 },
  daysElapsed: 19,
  daysInMonth: 31,
};

describe("budget alert rules", () => {
  it("sends only the highest threshold and consumes the lower one on a jump", () => {
    const events = budgetAlertCandidates(snapshot, preferences);
    expect(events.map(event => event.rule)).toEqual(["usage:75", "usage:90"]);
    expect(events.filter(event => event.message)).toEqual([
      expect.objectContaining({ scope: "total", rule: "usage:90", message: expect.stringContaining("90%") }),
    ]);
  });

  it("honours muted rules and enables category alerts separately", () => {
    expect(budgetAlertCandidates(snapshot, { ...preferences, thresholds: [] })).toEqual([]);
    const events = budgetAlertCandidates(snapshot, { ...preferences, categories: true });
    expect(events.filter(event => event.message).map(event => event.scope)).toEqual(["total", "category:7"]);
  });

  it("uses centavo comparisons and skips a zero budget", () => {
    const exact = { ...snapshot, total: { budget: 0.20, spent: 0.15, projected: 0.15 } };
    expect(budgetAlertCandidates(exact, preferences)[0]?.rule).toBe("usage:75");
    expect(budgetAlertCandidates({ ...snapshot, total: { ...snapshot.total, budget: 0 } }, preferences)).toEqual([]);
  });

  it("distinguishes known unpaid bills from a shortfall caused by category allocations", () => {
    const prefs = { ...preferences, thresholds: [], bills: true };
    expect(budgetAlertCandidates(snapshot, prefs)[0]?.message).toContain("3.00");
    expect(budgetAlertCandidates({ ...snapshot, availability: { ...snapshot.availability!, billsTotal: 4 } }, prefs)).toEqual([]);
    expect(budgetAlertCandidates({ ...snapshot, availability: { ...snapshot.availability!, status: "review" } }, prefs)).toEqual([]);
  });

  it("only forecasts a still-open, reliable budget that has room left", () => {
    const prefs = { ...preferences, thresholds: [], forecast: true };
    expect(budgetAlertCandidates(snapshot, prefs)[0]?.rule).toBe("forecast");
    expect(budgetAlertCandidates({ ...snapshot, daysElapsed: 31 }, prefs)).toEqual([]);
    expect(budgetAlertCandidates({ ...snapshot, availability: null }, prefs)).toEqual([]);
    expect(budgetAlertCandidates({ ...snapshot, total: { ...snapshot.total, spent: 110 } }, prefs)).toEqual([]);
  });
});
