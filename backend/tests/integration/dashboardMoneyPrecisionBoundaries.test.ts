import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../src/config/prisma";
import { getDashboardSummary } from "../../src/services/dashboard.service";
import { disconnectDb, makeOwnerWithProfile, resetDb } from "../setup/testDb";

/*
 * One centavo either side of break-even, and period percentages that a JS
 * double division got slightly wrong ((0.45 - 0.30) / 0.30 * 100 is
 * 50.000000000000014). Complements dashboardMoneyPrecision.test.ts.
 */

let owner: Awaited<ReturnType<typeof makeOwnerWithProfile>>;
const SEPTEMBER = { kind: "month", month: "2026-09" } as const;

beforeEach(async () => {
  await resetDb();
  owner = await makeOwnerWithProfile({ timezone: "Asia/Manila" }, ["Inventory", "Utilities"]);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-16T04:00:00.000Z"));
});

afterEach(() => vi.useRealTimers());
afterAll(disconnectDb);

async function addSale(date: string, amount: number) {
  await prisma.salesReferenceRecord.create({
    data: { businessProfileId: owner.profile.id, date: new Date(`${date}T00:00:00.000Z`), description: "Daily sales", amount, source: "MANUAL_ENTRY" },
  });
}

async function addExpense(date: string, amount: number, categoryId: number) {
  await prisma.expenseRecord.create({
    data: {
      businessProfileId: owner.profile.id,
      categoryId,
      date: new Date(`${date}T00:00:00.000Z`),
      description: "Purchase",
      amount,
      source: "MANUAL_ENTRY",
      reviewStatus: "Reviewed",
    },
  });
}

describe("dashboard money precision at the boundaries", () => {
  it("keeps a one-centavo loss negative and a one-centavo profit positive", async () => {
    await addExpense("2026-09-02", 100.15, owner.categories.Inventory!);
    await addExpense("2026-09-02", 1_000.20, owner.categories.Utilities!);
    await addSale("2026-09-02", 1_100.34);

    const loss = await getDashboardSummary(owner.user.id, owner.profile.id, SEPTEMBER);
    expect(loss.overview.totalSalesReference - loss.overview.totalExpenses).toBeLessThan(0);

    await addSale("2026-09-03", 0.02);
    const profit = await getDashboardSummary(owner.user.id, owner.profile.id, SEPTEMBER);
    expect(profit.overview.totalSalesReference - profit.overview.totalExpenses).toBeGreaterThan(0);
  });

  it("computes period percentages from exact amounts", async () => {
    await addExpense("2026-08-05", 0.30, owner.categories.Inventory!);
    await addExpense("2026-09-05", 0.20, owner.categories.Inventory!);
    await addExpense("2026-09-05", 0.25, owner.categories.Utilities!);

    const summary = await getDashboardSummary(owner.user.id, owner.profile.id, SEPTEMBER);

    expect(summary.periodComparison?.expenses).toEqual({ previous: 0.30, changeAmount: 0.15, changePercent: 50 });
    // Net went from -0.30 to -0.45: no percentage across a loss.
    expect(summary.periodComparison?.net).toEqual({ previous: -0.30, changeAmount: -0.15, changePercent: null });
  });

  it("reports a full drop to zero as -100%", async () => {
    await addSale("2026-08-05", 0.10);
    await addSale("2026-08-06", 0.20);

    const summary = await getDashboardSummary(owner.user.id, owner.profile.id, SEPTEMBER);

    expect(summary.periodComparison?.sales).toEqual({ previous: 0.30, changeAmount: -0.30, changePercent: -100 });
  });
});
