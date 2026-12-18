import { Prisma, type BusinessProfile } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PeriodSelection } from "../../src/lib/reportingPeriod";
import type { ExpenseBehaviorResult } from "../../src/services/insights.service";

const { readBehavior, findProfile } = vi.hoisted(() => ({ readBehavior: vi.fn(), findProfile: vi.fn() }));
vi.mock("../../src/config/prisma", () => ({ prisma: { businessProfile: { findFirst: findProfile } } }));
vi.mock("../../src/services/insights.service", async (original) => ({
  ...(await original<typeof import("../../src/services/insights.service")>()),
  getExpenseBehaviorForOwnedBusiness: readBehavior,
}));
vi.mock("../../src/lib/dates", async (original) => ({
  ...(await original<typeof import("../../src/lib/dates")>()),
  resolveBusinessToday: () => new Date("2026-12-19T00:00:00Z"),
}));

import { buildDirectReply } from "../../src/services/chatDirect.service";

const USER_ID = 4;
const pagePeriod: PeriodSelection = { kind: "month", month: "2026-11" };
const profile: BusinessProfile = {
  id: 9, userId: USER_ID, name: "Kape Shop", type: "Cafe",
  availableFunds: new Prisma.Decimal(50000), availableFundsBaselineAt: new Date("2026-01-01T00:00:00Z"),
  availableFundsBaselineDate: new Date("2026-01-01T00:00:00Z"), expectedMonthlyExpenses: new Prisma.Decimal(20000),
  expectedMonthlyExpensesSourceMonth: null, expenseRecordsCompleteThroughMonth: null,
  expenseRecordsCompleteThroughConfirmedAt: null, operatingDays: 26, timezone: "Asia/Manila",
  largeExpenseThresholdPercent: new Prisma.Decimal(20), logoUrl: null, createdAt: new Date("2026-01-01T00:00:00Z"), archivedAt: null,
};

const baseBehavior = (): ExpenseBehaviorResult => ({
  periodStart: new Date("2026-11-01T00:00:00Z"), periodEnd: new Date("2026-11-30T00:00:00Z"),
  previousPeriodStart: new Date("2026-10-01T00:00:00Z"), previousPeriodEnd: new Date("2026-10-31T00:00:00Z"),
  periodDays: 30,
  period: { kind: "month", month: "2026-11", start: "2026-11-01", end: "2026-11-30", days: 30, elapsedDays: 30, previous: { start: "2026-10-01", end: "2026-10-31" } },
  totals: { current: 19000, previous: 17500 },
  dailyTotals: [{ date: "2026-11-12", total: 9500, count: 3 }, { date: "2026-11-20", total: 4500, count: 2 }, { date: "2026-11-25", total: 5000, count: 3 }],
  dailyBucket: "day",
  categoryTrends: [
    { categoryId: 1, categoryName: "Supplies", current: 15000, previous: 9000, direction: "up", percentChange: 66.67, recordCount: 6, costBehavior: "variable", change: 6000 },
    { categoryId: 2, categoryName: "Utilities", current: 4000, previous: 8500, direction: "down", percentChange: -52.94, recordCount: 2, costBehavior: "fixed", change: -4500 },
  ],
  unusualExpenses: [{ id: 51, description: "Bulk coffee beans", amount: 8400, date: new Date("2026-11-12T00:00:00Z"), categoryId: 1, categoryName: "Supplies", zScore: 3.1, categoryMean: 1200, categoryStdDev: 300, detectedBy: "both" }],
  insufficientHistoryCategories: [{ categoryId: 3, categoryName: "Packaging", historyCount: 2 }],
  latestExpenseDate: new Date("2026-11-25T00:00:00Z"),
});

const ask = (question: string) => buildDirectReply(USER_ID, profile, question, [], "Expense Insights", pagePeriod);
const expectSelectedPeriod = () => {
  expect(readBehavior).toHaveBeenCalledTimes(1);
  expect(readBehavior.mock.calls[0]?.[0]).toMatchObject({ userId: USER_ID, profile: { id: profile.id } });
  expect(readBehavior.mock.calls[0]?.[1]).toEqual(pagePeriod);
};

describe("Expense Insights direct replies", () => {
  beforeEach(() => { vi.clearAllMocks(); findProfile.mockResolvedValue(profile); readBehavior.mockResolvedValue(baseBehavior()); });

  it("reports offsetting category changes and overall net for 'What changed most?'", async () => {
    const reply = await ask("What changed most?");
    expectSelectedPeriod();
    for (const fact of ["Supplies", "6,000", "Utilities", "4,500", "1,500"]) expect(reply?.answer).toContain(fact);
  });

  it("handles missing previous history for 'What changed most?' and 'Where did the money go?'", async () => {
    const base = baseBehavior();
    readBehavior.mockResolvedValue({ ...base, totals: { current: 19000, previous: 0 }, categoryTrends: base.categoryTrends.map((row) => ({ ...row, previous: 0, percentChange: null, change: row.current })) });
    const changed = await ask("What changed most?");
    expectSelectedPeriod();
    expect(changed?.answer).toMatch(/(?:no|without|missing|nothing|not enough).*(?:earlier|previous|prior)/i);
    expect(changed?.answer).toContain("Supplies");
    readBehavior.mockClear();
    const where = await ask("Where did the money go?");
    expectSelectedPeriod();
    for (const fact of ["19,000", "Supplies", "15,000"]) expect(where?.answer).toContain(fact);
    expect(`${where?.answer ?? ""} ${JSON.stringify(where?.table ?? "")}`).toContain("Utilities");
  });

  it("reports category mean outlier and no-baseline history for 'Is this unusual?'", async () => {
    const outlier = await ask("Is this unusual?");
    expectSelectedPeriod();
    for (const fact of ["Bulk coffee beans", "Supplies", "8,400", "1,200", "Packaging"]) expect(outlier?.answer).toContain(fact);
    readBehavior.mockClear();
    readBehavior.mockResolvedValue({ ...baseBehavior(), unusualExpenses: [] });
    const none = await ask("Is this unusual?");
    expectSelectedPeriod();
    expect(none?.answer).toMatch(/(?:no|none)\b.*unusual/i);
    expect(none?.answer).toContain("Packaging");
    expect(none?.answer).toMatch(/history|baseline/i);
  });

  it("reports lead category count, total, and peak day for 'Which records matter?'", async () => {
    const reply = await ask("Which records matter?");
    expectSelectedPeriod();
    for (const fact of ["Supplies", "6", "15,000", "9,500"]) expect(reply?.answer).toContain(fact);
    expect(reply?.answer).toMatch(/2026-11-12|Nov(?:ember)? 12/i);
  });

  it("reports counted expense and category counts and exclusions for 'What’s included?'", async () => {
    const reply = await ask("What’s included?");
    expectSelectedPeriod();
    expect(reply?.answer).toMatch(/\b8\b/);
    expect(reply?.answer).toMatch(/\b2\b/);
    expect(reply?.answer).toMatch(/pending/i);
    expect(reply?.answer).toMatch(/duplicate/i);
  });
});
