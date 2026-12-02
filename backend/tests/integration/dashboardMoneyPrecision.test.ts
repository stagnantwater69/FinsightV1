import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../src/config/prisma";
import { getDashboardSummary } from "../../src/services/dashboard.service";
import { disconnectDb, makeCategory, makeOwnerWithProfile, makeProfile, resetDb } from "../setup/testDb";

/*
 * Dashboard money is stored as Decimal(12,2) and must reach the API as the
 * exact centavo amount. Summing the per-category totals as JS numbers gave
 * 955111.3999999999 instead of 955111.40, and a business that exactly broke
 * even read as "Expenses exceeded sales" (net -2.27e-13 on the clients).
 */

let owner: Awaited<ReturnType<typeof makeOwnerWithProfile>>;
const SEPTEMBER = { kind: "month", month: "2026-09" } as const;

beforeEach(async () => {
  await resetDb();
  owner = await makeOwnerWithProfile({ timezone: "Asia/Manila" }, ["Inventory", "Utilities", "Rent"]);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-16T04:00:00.000Z"));
});

afterEach(() => vi.useRealTimers());
afterAll(disconnectDb);

async function addSale(date: string, amount: number, businessProfileId = owner.profile.id) {
  await prisma.salesReferenceRecord.create({
    data: { businessProfileId, date: new Date(`${date}T00:00:00.000Z`), description: "Daily sales", amount, source: "MANUAL_ENTRY" },
  });
}

async function addExpense(date: string, amount: number, categoryId: number, businessProfileId = owner.profile.id) {
  return prisma.expenseRecord.create({
    data: {
      businessProfileId,
      categoryId,
      date: new Date(`${date}T00:00:00.000Z`),
      description: "Purchase",
      amount,
      source: "MANUAL_ENTRY",
      reviewStatus: "Reviewed",
    },
  });
}

/** What both clients compute and test for the Net figure (web Dashboard.tsx, mobile dashboardFigures.ts). */
function clientNet(summary: Awaited<ReturnType<typeof getDashboardSummary>>) {
  return summary.overview.totalSalesReference - summary.overview.totalExpenses;
}

describe("dashboard money precision", () => {
  it("totals fractional amounts across categories to the exact centavo", async () => {
    await addExpense("2026-09-02", 455_111.10, owner.categories.Inventory!);
    await addExpense("2026-09-03", 300_000.10, owner.categories.Utilities!);
    await addExpense("2026-09-04", 200_000.20, owner.categories.Rent!);
    await addSale("2026-09-05", 955_111.40);

    const summary = await getDashboardSummary(owner.user.id, owner.profile.id, SEPTEMBER);

    expect(summary.overview.totalExpenses).toBe(955_111.40);
    expect(summary.overview.totalSalesReference).toBe(955_111.40);
    expect(clientNet(summary)).toBe(0);
    expect(summary.expenseCategoryBreakdown.map((c) => c.total)).toEqual([455_111.10, 300_000.10, 200_000.20]);
  });

  it("keeps an exact break-even at zero, so no client labels it a loss", async () => {
    await addExpense("2026-09-02", 100.15, owner.categories.Inventory!);
    await addExpense("2026-09-02", 1_000.20, owner.categories.Utilities!);
    await addSale("2026-09-02", 1_100.35);

    const summary = await getDashboardSummary(owner.user.id, owner.profile.id, SEPTEMBER);

    expect(summary.overview.totalExpenses).toBe(1_100.35);
    expect(clientNet(summary)).toBe(0);
    expect(clientNet(summary) < 0).toBe(false);
  });

  it("adds repeated small amounts without drift", async () => {
    for (const amount of [0.10, 0.20, 0.30, 0.40, 0.50, 0.60, 0.70]) {
      await addExpense("2026-09-03", amount, owner.categories.Inventory!);
      await addExpense("2026-09-03", amount, owner.categories.Utilities!);
    }
    await addExpense("2026-09-03", 0.01, owner.categories.Rent!);

    const summary = await getDashboardSummary(owner.user.id, owner.profile.id, SEPTEMBER);

    expect(summary.overview.totalExpenses).toBe(5.61);
    // Same request twice: the figures do not move.
    expect((await getDashboardSummary(owner.user.id, owner.profile.id, SEPTEMBER)).overview.totalExpenses).toBe(5.61);
  });

  it("reports no change when two periods are equal to the centavo", async () => {
    await addExpense("2026-08-05", 0.30, owner.categories.Inventory!);
    await addSale("2026-08-05", 1.00);
    await addExpense("2026-09-05", 0.10, owner.categories.Inventory!);
    await addExpense("2026-09-05", 0.20, owner.categories.Utilities!);
    await addSale("2026-09-05", 1.00);

    const summary = await getDashboardSummary(owner.user.id, owner.profile.id, SEPTEMBER);

    expect(summary.overview.totalExpenses).toBe(0.30);
    expect(summary.periodComparison?.expenses).toEqual({ previous: 0.30, changeAmount: 0, changePercent: 0 });
    expect(summary.periodComparison?.net).toEqual({ previous: 0.70, changeAmount: 0, changePercent: 0 });
  });

  it("gives exact differences between periods with fractional amounts", async () => {
    await addExpense("2026-08-05", 1_000.10, owner.categories.Inventory!);
    await addExpense("2026-09-05", 1_000.30, owner.categories.Inventory!);
    await addExpense("2026-09-05", 0.10, owner.categories.Utilities!);

    const summary = await getDashboardSummary(owner.user.id, owner.profile.id, SEPTEMBER);

    expect(summary.overview.totalExpenses).toBe(1_000.40);
    expect(summary.periodComparison?.expenses.changeAmount).toBe(0.30);
    expect(summary.periodComparison?.net).toMatchObject({ previous: -1_000.10, changeAmount: -0.30 });
  });

  it("returns zeros for an empty period", async () => {
    const summary = await getDashboardSummary(owner.user.id, owner.profile.id, SEPTEMBER);

    expect(summary.overview).toMatchObject({ totalExpenses: 0, totalSalesReference: 0 });
    expect(summary.expenseCategoryBreakdown).toEqual([]);
    expect(summary.periodComparison?.expenses).toEqual({ previous: 0, changeAmount: 0, changePercent: null });
  });

  it("sums the largest storable amounts exactly", async () => {
    await addExpense("2026-09-02", 9_999_999_999.99, owner.categories.Inventory!);
    await addExpense("2026-09-02", 9_999_999_999.99, owner.categories.Utilities!);
    await addExpense("2026-09-02", 0.03, owner.categories.Rent!);

    const summary = await getDashboardSummary(owner.user.id, owner.profile.id, SEPTEMBER);

    expect(summary.overview.totalExpenses).toBe(20_000_000_000.01);
  });

  it("stays exact after an edit and keeps each business's totals separate", async () => {
    const edited = await addExpense("2026-09-02", 0.10, owner.categories.Inventory!);
    await addExpense("2026-09-02", 0.20, owner.categories.Utilities!);
    await prisma.expenseRecord.update({ where: { id: edited.id }, data: { amount: 0.15 } });

    const second = await makeProfile(owner.user.id, { name: "Second Store", timezone: "Asia/Manila" });
    const secondA = await makeCategory(second.id, "Inventory");
    const secondB = await makeCategory(second.id, "Utilities");
    await addExpense("2026-09-02", 0.70, secondA.id, second.id);
    await addExpense("2026-09-02", 0.10, secondB.id, second.id);

    const first = await getDashboardSummary(owner.user.id, owner.profile.id, SEPTEMBER);
    const other = await getDashboardSummary(owner.user.id, second.id, SEPTEMBER);
    const firstAgain = await getDashboardSummary(owner.user.id, owner.profile.id, SEPTEMBER);

    expect(first.overview.totalExpenses).toBe(0.35);
    expect(other.overview.totalExpenses).toBe(0.80);
    expect(firstAgain.overview.totalExpenses).toBe(0.35);
  });
});
