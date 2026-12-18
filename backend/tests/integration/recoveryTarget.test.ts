import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { authUserId } = vi.hoisted(() => ({ authUserId: { value: "" } }));
vi.mock("../../src/config/supabase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/supabase")>();
  return {
    ...actual,
    supabaseAdmin: {
      auth: {
        getUser: async (token: string) =>
          token === "valid-token"
            ? { data: { user: { id: authUserId.value } }, error: null }
            : { data: { user: null }, error: new Error("bad token") },
      },
    },
  };
});

import request from "supertest";
import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { addMonths } from "../../src/services/budget.service";
import { businessDayString, disconnectDb, makeOwnerWithProfile, resetDb } from "../setup/testDb";

type Ctx = Awaited<ReturnType<typeof makeOwnerWithProfile>>;
let ctx: Ctx;
let other: Ctx;

const THIS_MONTH = businessDayString("Asia/Manila").slice(0, 7);
const LAST_MONTH = addMonths(THIS_MONTH, -1);

function as(owner: Ctx) {
  authUserId.value = owner.user.authId;
  return ["Authorization", "Bearer valid-token"] as const;
}

const getRecovery = (owner: Ctx, profileId = owner.profile.id) =>
  request(app).get("/api/v1/insights/recovery-target").query({ businessProfileId: profileId, months: 3 }).set(...as(owner));

async function owner() {
  const made = await makeOwnerWithProfile({}, ["Inventory", "Rent", "Equipment", "Owner withdrawals"]);
  await prisma.expenseCategory.update({ where: { id: made.categories.Rent! }, data: { costBehavior: "FIXED" } });
  return made;
}

function expense(o: Ctx, category: string, month: string, amount: number, extra: { reviewStatus?: string; duplicateStatus?: string } = {}) {
  return prisma.expenseRecord.create({
    data: {
      businessProfileId: o.profile.id, categoryId: o.categories[category]!, date: new Date(`${month}-01T00:00:00.000Z`),
      description: `${category} ${amount}`, amount, source: "MANUAL_ENTRY",
      reviewStatus: extra.reviewStatus ?? "Reviewed", duplicateStatus: extra.duplicateStatus ?? "Not a Duplicate",
    },
  });
}

function sale(o: Ctx, month: string, amount: number) {
  return prisma.salesReferenceRecord.create({
    data: {
      businessProfileId: o.profile.id, date: new Date(`${month}-01T00:00:00.000Z`), description: `Sale ${amount}`,
      amount, source: "MANUAL_ENTRY", reviewStatus: "Reviewed",
    },
  });
}

beforeEach(async () => {
  await resetDb();
  ctx = await owner();
  other = await owner();
});

afterAll(async () => {
  await disconnectDb();
});

describe("Sales target and category corrections", () => {
  it("saves, updates and clears the owner's monthly goal independently of break-even", async () => {
    const put = (who: Ctx, desiredProfit: number | null, month = THIS_MONTH) =>
      request(app).put("/api/v1/insights/recovery-target/sales-target").set(...as(who))
        .send({ businessProfileId: ctx.profile.id, month, desiredProfit });
    await sale(ctx, THIS_MONTH, 50_000);
    await expense(ctx, "Inventory", THIS_MONTH, 20_000);
    await expense(ctx, "Rent", THIS_MONTH, 12_000);
    await put(other, 1000).expect(404);
    await put(ctx, 6000, LAST_MONTH).expect(409);
    await put(ctx, 6000).expect(200);
    expect((await getRecovery(ctx)).body).toMatchObject({ target: 20_000, salesTarget: { desiredProfit: 6000, monthly: 30_000 } });
    await put(ctx, 0).expect(200);
    expect((await getRecovery(ctx)).body.salesTarget.monthly).toBe(20_000);
    await put(other, null).expect(404);
    await put(ctx, null).expect(200);
    expect((await getRecovery(ctx)).body.salesTarget.desiredProfit).toBeNull();
  });

  it("logs target changes once in All and keeps the business schedule after removal", async () => {
    const businessProfileId = ctx.profile.id;
    const put = (desiredProfit: number | null, openWeekdays?: number[]) =>
      request(app).put("/api/v1/insights/recovery-target/sales-target").set(...as(ctx))
        .send({ businessProfileId, month: THIS_MONTH, desiredProfit, openWeekdays });
    const history = (who: Ctx, tab = "all") => request(app).get("/api/v1/activity-history")
      .set(...as(who)).query({ businessProfileId, tab });
    await put(0, [1, 2, 3, 4, 5]).expect(200);
    await put(0, [1, 2, 3, 4, 5]).expect(200);
    await put(6000).expect(200);
    await put(null).expect(200);
    await put(null).expect(200);
    await history(other).expect(404);
    const items = (await history(ctx).expect(200)).body.items;
    expect(items).toMatchObject([
      { action: "SALES_TARGET_DELETED", amount: 6000 },
      { action: "SALES_TARGET_UPDATED", amount: 6000 },
      { action: "SALES_TARGET_CREATED", amount: 0 },
    ]);
    expect((await history(ctx, "records")).body.items).toHaveLength(0);
    expect((await getRecovery(ctx)).body.salesTarget).toMatchObject({
      desiredProfit: null, dayBasis: "schedule", week: { openWeekdays: [1, 2, 3, 4, 5] },
    });
  });

  it("counts only resolved expenses and protects saved types when the category is resolved", async () => {
    const url = `/api/v1/records/categories/${ctx.categories.Rent}`;
    const patch = (costBehavior: string) => request(app).patch(url).set(...as(ctx)).send({ costBehavior, costBehaviorSetBy: "owner" });
    const before = await expense(ctx, "Rent", THIS_MONTH, 500);
    expect((await patch("UNCLASSIFIED").expect(200)).body).toMatchObject({ costBehavior: "UNCLASSIFIED", costBehaviorSetBy: "owner" });
    const saved = await expense(ctx, "Rent", THIS_MONTH, 150);
    expect(saved.costBehaviorSnapshot).toBe("UNCLASSIFIED");
    expect((await getRecovery(ctx)).body).toMatchObject({
      status: "needs_review", costs: { fixed: 500, variable: 0 }, undeterminedCost: { count: 1, amount: 150 },
    });
    const edit = (id: number, who: Ctx, costBehaviorSnapshot: string) =>
      request(app).patch(`/api/v1/records/expenses/${id}`).set(...as(who)).send({ costBehaviorSnapshot });
    await edit(saved.id, other, "VARIABLE").expect(404);
    await patch("VARIABLE").expect(200);
    expect((await getRecovery(ctx)).body).toMatchObject({
      costs: { fixed: 500, variable: 150 }, undeterminedCost: { count: 0, amount: 0 },
    });
    await edit(before.id, ctx, "UNCLASSIFIED").expect(200);
    expect((await getRecovery(ctx)).body).toMatchObject({
      costs: { fixed: 0, variable: 150 }, undeterminedCost: { count: 1, amount: 500 },
    });
    await edit(before.id, ctx, "FIXED").expect(200);
    expect((await getRecovery(ctx)).body).toMatchObject({
      costs: { fixed: 500, variable: 150 }, undeterminedCost: { count: 0, amount: 0 },
    });
  });

  it("keeps historical classifications until a specific expense is corrected", async () => {
    const rent = await expense(ctx, "Rent", THIS_MONTH, 500);
    await prisma.expenseCategory.update({ where: { id: ctx.categories.Rent! }, data: { costBehavior: "VARIABLE" } });
    await expense(ctx, "Rent", THIS_MONTH, 100);
    expect((await getRecovery(ctx)).body.costs).toMatchObject({ fixed: 500, variable: 100 });
    const patch = (who: Ctx) => request(app).patch(`/api/v1/records/expenses/${rent.id}`)
      .set(...as(who)).send({ costBehaviorSnapshot: "VARIABLE" });
    await patch(other).expect(404);
    await patch(ctx).expect(200);
    expect((await getRecovery(ctx)).body.costs).toMatchObject({ fixed: 0, variable: 600 });
    const entry = await prisma.businessActivity.findFirst({ where: {
      businessProfileId: ctx.profile.id, action: "EXPENSE_UPDATED", entityId: rent.id,
    } });
    expect(entry?.details).toMatchObject({ changes: [{ field: "costType", from: "Fixed", to: "Variable" }] });
  });

  it("applies the same category status to page offsets, totals and recovery", async () => {
    const businessProfileId = ctx.profile.id;
    const category = await prisma.expenseCategory.create({ data: { businessProfileId, name: "Uncategorized" } });
    ctx.categories.Uncategorized = category.id;
    const first = await expense(ctx, "Uncategorized", THIS_MONTH, 12);
    await expense(ctx, "Rent", THIS_MONTH, 20);
    await expense(ctx, "Uncategorized", THIS_MONTH, 22);
    await sale(ctx, THIS_MONTH, 500);
    const search = (categoryStatus: string, offset = 0) => request(app).get("/api/v1/records/search")
      .query({ businessProfileId, categoryStatus, offset, includeTotal: true }).set(...as(ctx));
    expect((await search("undetermined", 1)).body).toMatchObject({ totalCount: 2, items: [{ id: first.id }] });
    expect((await search("determined")).body.totalCount).toBe(1);
    expect((await getRecovery(ctx)).body).toMatchObject({ undetermined: { count: 2, amount: 34 }, costs: { fixed: 20, variable: 0 } });
  });
});

describe("GET /insights/recovery-target", () => {
  it("explains the same under-review figure when the owner types only its amount in a continued chat", async () => {
    await sale(ctx, THIS_MONTH, 15_500);
    await expense(ctx, "Inventory", THIS_MONTH, 3_307.90);
    await expense(ctx, "Rent", THIS_MONTH, 21_533);
    await expense(ctx, "Inventory", THIS_MONTH, 3_000, { reviewStatus: "Needs Review" });
    await expense(ctx, "Equipment", THIS_MONTH, 217.40);
    await sale(other, THIS_MONTH, 999_999);
    expect((await getRecovery(ctx)).body).toMatchObject({
      status: "needs_review", target: 27_375.23, progress: null, remaining: null,
    });
    const businessProfileId = ctx.profile.id;
    const chat = "/api/v1/ai/conversations";
    const started = await request(app).post(chat).set(...as(ctx))
      .send({ businessProfileId, originModule: "Dashboard", question: "What are my sales this month?" }).expect(201);
    const response = await request(app).post(`${chat}/${started.body.conversation.id}/messages`).set(...as(ctx))
      .send({ businessProfileId, pageModule: "Recovery Target", question: "how did you get the 27375.23 from" }).expect(201);
    expect(response.body.provider).toBe("local");
    const answer = response.body.assistantMessage.content;
    for (const amount of ["27,375.23", "21,533.00", "15,500.00", "3,307.90", "12,192.10"]) expect(answer).toContain(amount);
    expect(answer).toMatch(/under review/i);
    expect(answer).not.toMatch(/threshold|999,999|more in sales|target reached/i);
  });

  it("reports insufficient data for a business with no records", async () => {
    const res = await getRecovery(ctx);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("insufficient_data");
    expect(res.body.target).toBeNull();
    expect(res.body.history).toHaveLength(3);
  });

  it("computes the spec example from recorded sales and costs, ignoring duplicates", async () => {
    await sale(ctx, THIS_MONTH, 100_000);
    await expense(ctx, "Inventory", THIS_MONTH, 40_000);
    await expense(ctx, "Rent", THIS_MONTH, 30_000);
    await expense(ctx, "Inventory", THIS_MONTH, 40_000, { duplicateStatus: "Confirmed Duplicate" });
    const res = await getRecovery(ctx);
    expect(res.body).toMatchObject({ target: 50_000, progress: 200, remaining: 0, estimatedProfit: 30_000, marginPercent: 60, status: "exceeded" });
    expect(res.body.categories.map((c: { name: string }) => c.name)).toEqual(["Inventory", "Rent"]);
  });

  it("keeps each business's records apart and rejects another owner's profile", async () => {
    await sale(other, THIS_MONTH, 999_999);
    await expense(other, "Rent", THIS_MONTH, 5_000);
    expect((await getRecovery(ctx)).body.status).toBe("insufficient_data");
    expect((await getRecovery(ctx, other.profile.id)).status).toBe(404);
  });

  it("retains cash outflows but excludes capital purchases and drawings from operating costs", async () => {
    await sale(ctx, THIS_MONTH, 32_500);
    await expense(ctx, "Inventory", THIS_MONTH, 13_000);
    await expense(ctx, "Rent", THIS_MONTH, 30_000);
    await expense(ctx, "Equipment", THIS_MONTH, 60_000);
    await expense(ctx, "Owner withdrawals", THIS_MONTH, 2_000);
    const res = await getRecovery(ctx);
    expect(res.body).toMatchObject({ target: 50_000, status: "below_target", progress: 65, remaining: 17_500,
      estimatedProfit: -10_500, excluded: { count: 2, amount: 62_000 } });
    expect(await prisma.expenseRecord.count({ where: { businessProfileId: ctx.profile.id } })).toBe(4);
  });

  it("accepts a calendar range without changing this month's loss or borrowing a past margin", async () => {
    await sale(ctx, LAST_MONTH, 100_000);
    await expense(ctx, "Inventory", LAST_MONTH, 40_000);
    await expense(ctx, "Rent", LAST_MONTH, 30_000);
    await sale(ctx, THIS_MONTH, 60_000);
    await expense(ctx, "Inventory", THIS_MONTH, 65_000);
    await expense(ctx, "Rent", THIS_MONTH, 30_000);
    const res = await request(app).get("/api/v1/insights/recovery-target")
      .query({ businessProfileId: ctx.profile.id, startMonth: LAST_MONTH, endMonth: LAST_MONTH }).set(...as(ctx));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ month: THIS_MONTH, status: "no_positive_margin", estimatedProfit: -35_000,
      target: null, progress: null, history: [{ month: LAST_MONTH, target: 50_000, status: "reached" }] });
  });

  it("rejects half ranges, invalid months, ambiguous filters and future dates", async () => {
    for (const query of [{ startMonth: LAST_MONTH }, { startMonth: "2026-13", endMonth: THIS_MONTH },
      { months: 3, startMonth: LAST_MONTH, endMonth: THIS_MONTH },
      { startMonth: THIS_MONTH, endMonth: addMonths(THIS_MONTH, 1) }]) {
      const res = await request(app).get("/api/v1/insights/recovery-target")
        .query({ businessProfileId: ctx.profile.id, ...query }).set(...as(ctx));
      expect(res.status).toBe(400);
    }
  });

  it("recalculates after an edit or delete and discloses expenses waiting for review", async () => {
    await sale(ctx, THIS_MONTH, 100_000);
    await expense(ctx, "Inventory", THIS_MONTH, 40_000);
    const rent = await expense(ctx, "Rent", THIS_MONTH, 30_000);
    await expense(ctx, "Inventory", THIS_MONTH, 9_000, { reviewStatus: "Needs Review" });
    let res = await getRecovery(ctx);
    expect(res.body.status).toBe("needs_review");
    expect(res.body.pending).toEqual({ count: 1, amount: 9_000, significant: true });

    await prisma.expenseRecord.update({ where: { id: rent.id }, data: { amount: 36_000 } });
    res = await getRecovery(ctx);
    expect(res.body.target).toBe(60_000);

    await prisma.expenseRecord.delete({ where: { id: rent.id } });
    res = await getRecovery(ctx);
    expect(res.body.target).toBe(0);
  });

  it("rates last month in the history on its own records", async () => {
    await sale(ctx, LAST_MONTH, 45_000);
    await expense(ctx, "Inventory", LAST_MONTH, 18_000);
    await expense(ctx, "Rent", LAST_MONTH, 30_000);
    const res = await getRecovery(ctx);
    expect(res.body.history.at(-2)).toEqual({ month: LAST_MONTH, sales: 45_000, target: 50_000, status: "below_target" });
    expect(res.body.history.at(-1).status).toBe("in_progress");
  });
});
