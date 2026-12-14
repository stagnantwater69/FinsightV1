import { afterEach, describe, expect, it, vi } from "vitest";
import { computeBudget, type BudgetCategoryLine } from "../../src/services/budget.service";
import {
  availabilityAdvice, computeBudgetAvailability, getBudgetAvailability, reconcileBudgetBills,
} from "../../src/services/budgetAvailability.service";
import { Prisma } from "@prisma/client";
import { prisma } from "../../src/config/prisma";
import { RUNTIME_DETECTION_CONFIG } from "../../src/services/anomalyDetection/config";
import type { OwnedBusinessContext } from "../../src/services/ownedBusinessContext.service";

const asOf = "2026-12-21";
const date = (key: string) => new Date(key + "T00:00:00Z");
const schedule = {
  id: 8, label: "Shop rent", categoryId: 2, vendor: "Unit Co", intervalDays: 30,
  expectedAmount: 8000, nextDueDate: date("2026-12-20"), lastRecordedDate: null,
  createdAt: date("2026-11-01"),
};
const expense = {
  id: 3, description: "Shop Rent", vendor: "Unit Co.", categoryId: 2,
  amount: 8000, date: date("2026-12-20"),
};
const budget = (lines: [BudgetCategoryLine["costBehavior"], number | null, number][]) => computeBudget({
  month: "2026-12", today: asOf, pastExpenses: [], pastSales: [], largestRecords: [], nextOverrides: [],
  deferDailyAdvice: true,
  categories: lines.map(([costBehavior], i) => ({ id: i + 1, name: "C" + (i + 1), costBehavior })),
  overrides: lines.flatMap(([, amount], i) => amount === null ? [] : [{ categoryId: i + 1, amount }]),
  spent: lines.map(([, , amount], i) => ({ categoryId: i + 1, amount })),
  salesThisMonth: 0,
});

describe("everyday spending allowance", () => {
  it("adds the per-day cut to overspend advice using the open days left", () => {
    const b = budget([["VARIABLE", 1000, 3000]]);
    expect(b.advice[0]?.message).not.toContain("days left");
    const advice = availabilityAdvice(b, computeBudgetAvailability(b, 9, "operating", [], "included"));
    expect(advice[0]?.message).toMatch(/ Hold off on it for the 9 days left\.$/);
  });
  it("deducts overspent and unbudgeted categories", () => {
    const b = budget([["VARIABLE", 6000, 0], ["VARIABLE", 1000, 3000]]);
    expect(computeBudgetAvailability(b, 10, "operating", [], "included")).toMatchObject({
      available: 4000, shortfall: 0, dailyAmount: 400,
    });
    const unplanned = budget([["VARIABLE", 6000, 0], ["VARIABLE", 1000, 3000], ["UNCLASSIFIED", null, 1000]]);
    expect(computeBudgetAvailability(unplanned, 10, "calendar", [], "included").dailyAmount).toBe(300);
    expect(b.advice[0]?.message).not.toContain("days left");
    expect(budget([["VARIABLE", 0, 0]]).categories[0]?.status).toBe("on_track");
    expect(budget([["VARIABLE", 0, 0]]).total.status).toBe("on_track");
    expect(budget([["VARIABLE", null, 0]]).total.status).toBe("no_budget");
    expect(budget([["VARIABLE", 0, 0.01]]).total.status).toBe("over");
  });

  it("sets aside fixed, mixed and unknown allocations once, and keeps the same allowance after paying rent", () => {
    const bills = reconcileBudgetBills([schedule], [], asOf);
    const before = budget([["VARIABLE", 40000, 28000], ["FIXED", 8000, 0], ["MIXED", 1000, 0], ["UNCLASSIFIED", 1000, 0]]);
    const after = budget([["VARIABLE", 40000, 28000], ["FIXED", 8000, 8000], ["MIXED", 1000, 0], ["UNCLASSIFIED", 1000, 0]]);
    expect(computeBudgetAvailability(before, 12, "operating", bills, "included")).toMatchObject({
      available: 12000, protectedAmount: 10000, dailyAmount: 1000,
    });
    expect(computeBudgetAvailability(after, 12, "operating", reconcileBudgetBills([schedule], [expense], asOf), "included"))
      .toMatchObject({ available: 12000, protectedAmount: 2000, dailyAmount: 1000 });
  });

  it("protects the full value of a bill larger than its allocation", () => {
    const b = budget([["VARIABLE", 1000, 0], ["FIXED", 5000, 0]]);
    const a = computeBudgetAvailability(b, 12, "operating", reconcileBudgetBills([schedule], [], asOf), "included");
    expect(a).toMatchObject({ protectedAmount: 8000, available: 0, dailyAmount: 0, shortfall: 2000 });
    expect(availabilityAdvice(b, a).some(tip => tip.kind === "on_track")).toBe(false);
  });

  it("keeps an explicit zero separate from a missing budget and floors whole centavos", () => {
    const check = (amount: number | null, days: number) =>
      computeBudgetAvailability(budget([["VARIABLE", amount, 0]]), days, "calendar", [], "disabled");
    expect(check(null, 10)).toMatchObject({ status: "no_budget", available: null, dailyAmount: null });
    expect(check(0, 10)).toMatchObject({ status: "ready", available: 0, dailyAmount: 0 });
    expect(check(10.01, 3).dailyAmount).toBe(3.33);
    expect(check(4.35, 3).dailyAmount).toBe(1.45);
    expect(check(10, 0).dailyAmount).toBeNull();
  });
});

describe("bill reconciliation", () => {
  const bills = (entries: typeof expense[]) => reconcileBudgetBills([schedule], entries, asOf);
  it("does not settle a bill just because its amount matches", () => {
    expect(bills([{ ...expense, vendor: "Other" }])).toMatchObject([{ amount: 8000, needsReview: false }]);
    expect(bills([{ ...expense, description: "Other" }])).toMatchObject([{ amount: 8000, needsReview: false }]);
    expect(bills([expense])).toEqual([]);
    const future = date("2026-12-22");
    expect(reconcileBudgetBills([{ ...schedule, nextDueDate: future }], [{ ...expense, date: future }], asOf))
      .toMatchObject([{ amount: 8000 }]);
  });
  it("uses a partial payment once even if returned twice", () => {
    const part = { ...expense, amount: 1000 };
    expect(bills([part, part])).toMatchObject([{ amount: 7000, needsReview: false }]);
  });
  it("checks a payment even after the recurring detector advances the schedule", () => {
    const advanced = { ...schedule, lastRecordedDate: expense.date, nextDueDate: date("2027-01-19") };
    expect(reconcileBudgetBills([advanced], [expense], asOf)).toEqual([]);
    expect(reconcileBudgetBills([advanced], [{ ...expense, amount: 700 }], asOf)).toMatchObject([{ amount: 7300 }]);
    expect(reconcileBudgetBills([advanced], [], asOf)).toMatchObject([{ needsReview: true }]);
    const early = { ...advanced, lastRecordedDate: date("2026-11-30") };
    expect(reconcileBudgetBills([early], [{ ...expense, amount: 1000, date: early.lastRecordedDate }], asOf))
      .toMatchObject([{ amount: 7000 }]);
  });
  it("never settles a bill from a previous payment, including the ambiguous day of declaration", () => {
    const declared = { ...schedule, createdAt: expense.date };
    expect(reconcileBudgetBills([declared], [expense], asOf)).toMatchObject([{ needsReview: true }]);
    expect(reconcileBudgetBills([declared], [{ ...expense, date: date("2026-12-19") }], asOf))
      .toMatchObject([{ amount: 8000, needsReview: false }]);
    expect(bills([{ ...expense, date: date("2026-12-21") }])).toMatchObject([{ needsReview: true }]);
  });
  it("includes multiple upcoming occurrences regardless of opening hours and stops at month end", () => {
    const weekly = { ...schedule, intervalDays: 7, nextDueDate: date("2026-12-17") };
    expect(reconcileBudgetBills([weekly], [], asOf).map(b => b.dueDate))
      .toEqual(["2026-12-17", "2026-12-24", "2026-12-31"]);
    const stale = { ...weekly, nextDueDate: date("2026-11-26") };
    expect(reconcileBudgetBills([stale], [], asOf).map(b => b.dueDate))
      .toEqual(["2026-11-26", "2026-12-03", "2026-12-10", "2026-12-17", "2026-12-24", "2026-12-31"]);
  });
  it("retains earlier short payments when a weekly schedule has advanced more than once", () => {
    const weekly = { ...schedule, intervalDays: 7, nextDueDate: date("2026-12-27"), lastRecordedDate: expense.date };
    const part = { ...expense, id: 2, date: date("2026-12-13"), amount: 7000 };
    expect(reconcileBudgetBills([weekly], [part, expense], asOf)).toMatchObject([
      { dueDate: "2026-12-13", amount: 1000 },
      { dueDate: "2026-12-27", amount: 8000 },
    ]);
  });
  it("withholds the allowance on matching collisions, reversals and older arrears", () => {
    const b = budget([["VARIABLE", 30000, 0], ["VARIABLE", 8000, 8000]]);
    for (const pending of [
      reconcileBudgetBills([schedule, { ...schedule, id: 15 }], [expense], asOf),
      bills([{ ...expense, amount: -8000 }]),
      reconcileBudgetBills([{ ...schedule, nextDueDate: date("2024-11-10") }], [], asOf),
    ]) {
      expect(computeBudgetAvailability(b, 10, "calendar", pending, "included"))
        .toMatchObject({ status: "review", billCoverage: "review", available: null, dailyAmount: null });
    }
  });
});

describe("business-scoped availability reads", () => {
  const context = { userId: 77, profile: { id: 13, userId: 77 } } as OwnedBusinessContext;
  const flags = RUNTIME_DETECTION_CONFIG.featureFlags;
  const recurring = flags.recurring;
  afterEach(() => {
    flags.recurring = recurring;
    vi.restoreAllMocks();
  });
  const b = budget([["VARIABLE", 900, 0]]);
  it("respects operating weekdays and date overrides, with no recurring reads when disabled", async () => {
    flags.recurring = false;
    const calendar = vi.spyOn(prisma.businessOperatingDay, "findMany").mockResolvedValue(
      Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, isOpen: true })) as never,
    );
    vi.spyOn(prisma.businessOperatingDayOverride, "findMany").mockResolvedValue([{ date: date("2026-12-23"), type: "CLOSED" }] as never);
    const schedules = vi.spyOn(prisma.recurringSchedule, "findMany");
    expect(await getBudgetAvailability(context, b, asOf)).toMatchObject({
      dayBasis: "operating", daysRemaining: 9, dailyAmount: 100, billCoverage: "disabled",
    });
    expect(calendar).toHaveBeenCalledWith(expect.objectContaining({ where: { businessProfileId: 13 } }));
    expect(schedules).not.toHaveBeenCalled();
  });
  it("only loads active schedules and counted payments from this profile, falling back to calendar days", async () => {
    flags.recurring = true;
    vi.spyOn(prisma.businessOperatingDay, "findMany").mockResolvedValue([]);
    const schedules = vi.spyOn(prisma.recurringSchedule, "findMany").mockResolvedValue([schedule] as never);
    const expenses = vi.spyOn(prisma.expenseRecord, "findMany").mockResolvedValue([{ ...expense, amount: 6500 }] as never);
    expect(await getBudgetAvailability(context, budget([["VARIABLE", 10000, 0], ["VARIABLE", 8000, 6500]]), asOf))
      .toMatchObject({ dayBasis: "calendar", daysRemaining: 10, dailyAmount: 1000, billsTotal: 1500,
        protectedByCategory: expect.arrayContaining([{ categoryId: 2, amount: 1500 }]) });
    expect(schedules).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      businessProfileId: 13, businessProfile: { userId: 77 }, isActive: true,
    }) }));
    expect(expenses).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      businessProfileId: 13, businessProfile: { userId: 77 },
      AND: expect.arrayContaining([expect.objectContaining({
        reviewStatus: "Reviewed", duplicateStatus: "Not a Duplicate", duplicateOfRecordId: null,
      })]),
    }) }));
  });
  it("does not query current schedules for a historical budget", async () => {
    const calendar = vi.spyOn(prisma.businessOperatingDay, "findMany");
    expect(await getBudgetAvailability(context, b, "2027-01-01")).toBeNull();
    expect(calendar).not.toHaveBeenCalled();
  });
  it("withholds the daily estimate when data cannot be loaded", async () => {
    flags.recurring = false;
    vi.spyOn(prisma.businessOperatingDay, "findMany").mockRejectedValue(new Error("read failed"));
    expect(await getBudgetAvailability(context, b, asOf)).toMatchObject({ status: "unavailable", dailyAmount: null });
  });
  it("rethrows a database error inside a transaction, which Postgres has already aborted", async () => {
    flags.recurring = false;
    const failure = new Prisma.PrismaClientKnownRequestError("statement timeout", { code: "P2010", clientVersion: "test" });
    const tx = {
      businessOperatingDay: { findMany: vi.fn().mockRejectedValue(failure) },
      businessOperatingDayOverride: { findMany: vi.fn().mockResolvedValue([]) },
    } as unknown as Prisma.TransactionClient;
    await expect(getBudgetAvailability(context, b, asOf, tx)).rejects.toBe(failure);
    // Outside a transaction the same error still only withholds the estimate.
    vi.spyOn(prisma.businessOperatingDay, "findMany").mockRejectedValue(failure);
    expect(await getBudgetAvailability(context, b, asOf)).toMatchObject({ status: "unavailable" });
  });
});
