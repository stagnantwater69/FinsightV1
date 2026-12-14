import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../src/config/prisma";
import { addMonths } from "../../src/services/budget.service";
import { getBudget, saveBudgets } from "../../src/services/budgetData.service";
import { getBudgetHistory } from "../../src/services/budgetHistory.service";
import { businessDayString, disconnectDb, makeOwnerWithProfile, resetDb } from "../setup/testDb";

type Owner = Awaited<ReturnType<typeof makeOwnerWithProfile>>;
let ctx: Owner;
const today = businessDayString("Asia/Manila");
const month = today.slice(0, 7);
const date = new Date(month + "-01T00:00:00Z");

function save(amount: number, expectedRevision: number, requestId: string) {
  return saveBudgets(ctx.user.id, ctx.profile.id, month, [{ categoryId: ctx.categories.Materials!, amount }],
    { expectedRevision, requestId });
}

beforeEach(async () => {
  await resetDb();
  ctx = await makeOwnerWithProfile({}, ["Materials", "Rent"]);
});
afterAll(disconnectDb);

describe("budget revision history", () => {
  it("preserves the first approved amount, includes untouched categories and reconciles revised totals to the chart", async () => {
    await prisma.expenseRecord.create({
      data: {
        businessProfileId: ctx.profile.id, categoryId: ctx.categories.Rent!,
        date: new Date(addMonths(month, -1) + "-01T00:00:00Z"),
        description: "Rent", amount: 5000, source: "MANUAL_ENTRY", reviewStatus: "Reviewed",
      },
    });
    await save(45000, 0, "first");
    await save(50000, 1, "second");
    await prisma.expenseRecord.create({
      data: {
        businessProfileId: ctx.profile.id, categoryId: ctx.categories.Materials!, date,
        description: "Materials", amount: 52000, source: "MANUAL_ENTRY", reviewStatus: "Reviewed",
      },
    });
    await prisma.expenseCategory.update({ where: { id: ctx.categories.Materials! }, data: { name: "Renamed" } });
    const history = await getBudgetHistory(ctx.user.id, ctx.profile.id, { months: 3 });
    expect(history.months).toHaveLength(3);
    expect(history.months.at(-1)).toMatchObject({
      month, revision: 2, source: "approved", original: 50000, revised: 55000, actual: 52000,
    });
    expect(history.categories).toContainEqual({ categoryId: ctx.categories.Materials, name: "Materials" });
    expect(history.days.at(-1)?.planned).toBe(55000);
    expect(history.days[0]?.actual).toBe(52000);
    const rent = await getBudgetHistory(ctx.user.id, ctx.profile.id, { categoryId: ctx.categories.Rent });
    expect(rent.months.at(-1)).toMatchObject({ original: 5000, revised: 5000, actual: 0 });
    expect(rent.days.at(-1)?.planned).toBe(5000);
  });

  it("accepts a retry, rejects reusing its ID with different amounts and rejects a stale new edit", async () => {
    await save(700, 0, "first");
    await save(900, 1, "second");
    await save(700, 0, "first");
    await expect(save(100, 0, "first")).rejects.toMatchObject({ status: 409 });
    await expect(save(200, 1, "third")).rejects.toMatchObject({ status: 409 });
    expect(await getBudget(ctx.user.id, ctx.profile.id)).toMatchObject({ revision: 2, total: { budget: 900 } });
    expect(await prisma.budgetRevision.count({ where: { businessProfileId: ctx.profile.id } })).toBe(2);
  });

  it("records which saved amounts the owner set, and a past month reads only those as budgets", async () => {
    await save(700, 0, "first");
    const lines = await prisma.budgetRevisionLine.findMany({ where: { revision: { businessProfileId: ctx.profile.id } } });
    expect(lines).toContainEqual(expect.objectContaining({ categoryId: ctx.categories.Materials, overridden: true }));
    expect(lines).toContainEqual(expect.objectContaining({ categoryId: ctx.categories.Rent, overridden: false }));

    // Last month: Materials was owner-set, Rent was a 0 recommendation, Repairs did not exist yet.
    const last = addMonths(month, -1);
    const lastStart = new Date(last + "-01T00:00:00Z");
    const repairs = await prisma.expenseCategory.create({ data: { businessProfileId: ctx.profile.id, name: "Repairs" } });
    await prisma.budgetRevision.create({ data: {
      businessProfileId: ctx.profile.id, month: lastStart, revision: 1, operation: "edit",
      lines: { createMany: { data: [
        { categoryId: ctx.categories.Materials!, name: "Materials", costBehavior: "VARIABLE", amount: 500, overridden: true },
        { categoryId: ctx.categories.Rent!, name: "Rent", costBehavior: "FIXED", amount: 0, overridden: false },
      ] } },
    } });
    await prisma.expenseRecord.createMany({ data: [ctx.categories.Rent!, repairs.id].map(categoryId => ({
      businessProfileId: ctx.profile.id, categoryId, date: new Date(last + "-05T00:00:00Z"),
      description: "Spend", amount: 800, source: "MANUAL_ENTRY" as const, reviewStatus: "Reviewed",
    })) });
    const past = await getBudget(ctx.user.id, ctx.profile.id, last);
    const line = (id: number) => past.categories.find(c => c.categoryId === id);
    expect(line(ctx.categories.Materials!)).toMatchObject({ budget: 500, overridden: true });
    expect(line(ctx.categories.Rent!)).toMatchObject({ budget: 0, overridden: false, status: "no_budget" });
    expect(line(repairs.id)).toMatchObject({ budget: 0, overridden: false, status: "no_budget" });
  });

  it("serializes simultaneous saves with the same expected revision", async () => {
    const settled = await Promise.allSettled([save(1200, 0, "first"), save(600, 0, "second")]);
    expect(settled.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(settled.find(result => result.status === "rejected")).toMatchObject({ reason: { status: 409 } });
    expect((await getBudget(ctx.user.id, ctx.profile.id)).revision).toBe(1);
  });

  it("captures legacy overrides and refuses to invent older approvals", async () => {
    await prisma.categoryBudget.create({
      data: { businessProfileId: ctx.profile.id, categoryId: ctx.categories.Materials!, month: date, amount: 1300 },
    });
    await save(900, 0, "edit");
    const past = addMonths(month, -1);
    const history = await getBudgetHistory(ctx.user.id, ctx.profile.id, { month: past, months: 3 });
    expect(history.months.at(-1)).toMatchObject({ source: "captured", original: 1300, revised: 900 });
    expect(history.months.at(-2)).toMatchObject({ original: null, source: "estimated" });
    expect(history.days.every(d => d.forecast === null)).toBe(true);
  });

  it("updates the current trend after a backdated correction without rewriting the original target", async () => {
    await save(1200, 0, "approval");
    const base = {
      businessProfileId: ctx.profile.id, categoryId: ctx.categories.Rent!,
      description: "Rent", amount: 400, source: "MANUAL_ENTRY" as const, reviewStatus: "Reviewed",
    };
    await prisma.expenseRecord.create({ data: { ...base, date: new Date(addMonths(month, -1) + "-01T00:00:00Z") } });
    const tomorrow = new Date(today);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    await prisma.expenseRecord.create({ data: { ...base, date: tomorrow } });
    const history = await getBudgetHistory(ctx.user.id, ctx.profile.id);
    const live = await getBudget(ctx.user.id, ctx.profile.id);
    expect(history.months.at(-1)).toMatchObject({ original: 1200, revised: 1600, actual: 0 });
    expect(history.days.at(-1)?.planned).toBe(live.total.budget);
    expect(history.days.find(d => d.date === today)?.actual).toBe(live.total.spent);
  });

  it("cannot read history for a foreign business or filter by its category", async () => {
    const other = await makeOwnerWithProfile({}, ["Ingredients"]);
    await expect(getBudgetHistory(ctx.user.id, other.profile.id)).rejects.toMatchObject({ status: 404 });
    await expect(getBudgetHistory(ctx.user.id, ctx.profile.id, { categoryId: other.categories.Ingredients }))
      .rejects.toMatchObject({ status: 404 });
    await expect(getBudgetHistory(ctx.user.id, ctx.profile.id, { months: 3, month: addMonths(month, -3) }))
      .rejects.toMatchObject({ status: 400 });
  });
});
