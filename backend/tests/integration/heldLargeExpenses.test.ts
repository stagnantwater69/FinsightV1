import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../src/config/prisma";
import * as expenses from "../../src/services/expenseRecord.service";
import { disconnectDb, makeOwnerWithProfile, resetDb, utcDay } from "../setup/testDb";

let ctx: Awaited<ReturnType<typeof makeOwnerWithProfile>>;

beforeEach(async () => {
  await resetDb();
  ctx = await makeOwnerWithProfile({ expectedMonthlyExpenses: 60000, largeExpenseThresholdPercent: 25 });
});

afterAll(disconnectDb);

/** A record as saved before Phase 1: large, and held for it. */
function seed(over: Partial<{ amount: number; large: boolean; review: string; duplicate: string; description: string }> = {}, owner = ctx) {
  return prisma.expenseRecord.create({
    data: {
      businessProfileId: owner.profile.id,
      categoryId: owner.categories.Inventory!,
      date: utcDay(-3),
      description: over.description ?? "Old bulk delivery",
      amount: over.amount ?? 20000,
      source: "CSV_UPLOAD",
      largeExpenseFlag: over.large ?? true,
      reviewStatus: over.review ?? "Needs Review",
      duplicateStatus: over.duplicate ?? "Not a Duplicate",
    },
  });
}

describe("confirm all large expenses on hold", () => {
  it("previews exactly the records it will confirm, with their total", async () => {
    const a = await seed({ amount: 20000 });
    const b = await seed({ amount: 30000, description: "Freezer" });
    await seed({ duplicate: "Flagged" });
    await seed({ large: false });
    await seed({ review: "Reviewed" });

    const preview = await expenses.previewHeldLargeExpenses(ctx.user.id, ctx.profile.id);
    expect(preview.count).toBe(2);
    expect(preview.total).toBe(50000);
    expect(preview.ids.sort()).toEqual([a.id, b.id].sort());
    expect(preview.sample[0]).toMatchObject({ id: b.id, description: "Freezer", amount: 30000 });

    expect(await expenses.confirmHeldLargeExpenses(ctx.user.id, ctx.profile.id, preview.ids)).toBe(2);
    const after = await prisma.expenseRecord.findMany({ where: { id: { in: preview.ids } } });
    expect(after.every((r) => r.reviewStatus === "Reviewed" && r.largeExpenseFlag)).toBe(true);
    expect((await expenses.previewHeldLargeExpenses(ctx.user.id, ctx.profile.id)).count).toBe(0);
  });

  it("re-checks each record, so one that became a duplicate stays held", async () => {
    const a = await seed();
    const b = await seed({ description: "Second" });
    const preview = await expenses.previewHeldLargeExpenses(ctx.user.id, ctx.profile.id);
    await prisma.expenseRecord.update({ where: { id: b.id }, data: { duplicateStatus: "Flagged" } });

    expect(await expenses.confirmHeldLargeExpenses(ctx.user.id, ctx.profile.id, preview.ids)).toBe(1);
    expect((await prisma.expenseRecord.findUniqueOrThrow({ where: { id: a.id } })).reviewStatus).toBe("Reviewed");
    expect((await prisma.expenseRecord.findUniqueOrThrow({ where: { id: b.id } })).reviewStatus).toBe("Needs Review");
  });

  it("never touches another owner's records, even when given their ids", async () => {
    const other = await makeOwnerWithProfile({ expectedMonthlyExpenses: 60000, largeExpenseThresholdPercent: 25 });
    const theirs = await seed({}, other);

    await expect(expenses.previewHeldLargeExpenses(ctx.user.id, other.profile.id)).rejects.toMatchObject({ status: 404 });
    await expect(expenses.confirmHeldLargeExpenses(ctx.user.id, other.profile.id, [theirs.id])).rejects.toMatchObject({ status: 404 });
    expect(await expenses.confirmHeldLargeExpenses(ctx.user.id, ctx.profile.id, [theirs.id])).toBe(0);
    expect((await prisma.expenseRecord.findUniqueOrThrow({ where: { id: theirs.id } })).reviewStatus).toBe("Needs Review");
  });
});
