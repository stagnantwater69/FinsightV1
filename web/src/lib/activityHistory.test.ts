import { describe, expect, it } from "vitest";
import { activityKind, activitySource, activitySummary, activityTitle, type ActivityItem } from "./activityHistory";

const base: ActivityItem = {
  id: 1, action: "EXPENSE_CREATED", entityType: "EXPENSE", entityId: 9, source: "MANUAL_ENTRY",
  label: "Coffee beans", amount: 850, details: { date: "2026-12-16" }, createdAt: "2026-12-17T02:32:00.000Z",
};

describe("activity wording", () => {
  it("shows a deposit as funds with its amount", () => {
    const deposit: ActivityItem = { ...base, entityType: "FUND", action: "FUNDS_ADDED", label: "Business funds" };
    expect(activityTitle(deposit)).toBe("Added funds");
    expect(activitySummary(deposit)).toContain("850.00");
    expect(activityKind(deposit)).toBe("added");
  });

  it("names each change plainly", () => {
    expect(activityTitle(base)).toBe("Added expense");
    expect(activityTitle({ ...base, action: "SALE_RESTORED", entityType: "SALE" })).toBe("Restored sale");
    expect(activityTitle({ ...base, action: "CSV_IMPORT_UNDONE", entityType: "CSV_IMPORT" })).toBe("Undid CSV import");
    expect(activityKind({ ...base, action: "EXPENSE_DELETED" })).toBe("deleted");
  });

  it("shows an edited amount as before and after", () => {
    const edited = { ...base, action: "EXPENSE_UPDATED", amount: 950, details: { changes: [{ field: "amount" as const, from: "850.00", to: "950.00" }] } };
    expect(activitySummary(edited)).toMatch(/850\.00 → .*950\.00/);
  });

  it("counts an import instead of listing its rows", () => {
    const imported = { ...base, action: "CSV_IMPORTED", entityType: "CSV_IMPORT" as const, source: null, amount: null, details: { expenses: 350, sales: 1, flagged: 2, skipped: 0 } };
    expect(activitySummary(imported)).toBe("350 expenses · 1 sale · 2 possible duplicates");
  });

  it("says why a record disappeared when it went with its receipt", () => {
    expect(activitySource({ ...base, action: "EXPENSE_DELETED", details: { reason: "receipt_deleted" } })).toBe("Removed with its receipt");
    expect(activitySource({ ...base, source: "RECEIPT_SCAN" })).toBe("From a receipt scan");
  });
});
