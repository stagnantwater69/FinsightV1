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

const TODAY = businessDayString("Asia/Manila");
const THIS_MONTH = TODAY.slice(0, 7);
const DAY = Number(TODAY.slice(8, 10));
const DAYS_IN_MONTH = new Date(Date.UTC(Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7)), 0)).getUTCDate();
const ago = (n: number) => addMonths(THIS_MONTH, -n);

function as(owner: Ctx) {
  authUserId.value = owner.user.authId;
  return ["Authorization", "Bearer valid-token"] as const;
}

function getBudget(owner: Ctx, profileId = owner.profile.id, month?: string) {
  return request(app)
    .get("/api/v1/insights/budget")
    .query({ businessProfileId: profileId, ...(month ? { month } : {}) })
    .set(...as(owner));
}

function putBudgets(owner: Ctx, month: string, categories: { categoryId: number; amount: number | null }[], profileId = owner.profile.id) {
  return request(app)
    .put(`/api/v1/business-profiles/${profileId}/budgets/${month}`)
    .set(...as(owner))
    .send({ categories });
}

async function expense(owner: Ctx, category: string, month: string, amount: number, day = "15", extra: { reviewStatus?: string } = {}) {
  await prisma.expenseRecord.create({
    data: {
      businessProfileId: owner.profile.id,
      categoryId: owner.categories[category]!,
      date: new Date(`${month}-${day}T00:00:00.000Z`),
      description: `${category} ${amount}`,
      amount,
      source: "MANUAL_ENTRY",
      reviewStatus: extra.reviewStatus ?? "Reviewed",
    },
  });
}

async function sale(owner: Ctx, month: string, amount: number, day = "15") {
  await prisma.salesReferenceRecord.create({
    data: {
      businessProfileId: owner.profile.id,
      date: new Date(`${month}-${day}T00:00:00.000Z`),
      description: `Sale ${amount}`,
      amount,
      source: "MANUAL_ENTRY",
      reviewStatus: "Reviewed",
    },
  });
}

const line = (body: { categories: { name: string }[] }, name: string) => body.categories.find((c) => c.name === name) as Record<string, unknown>;

beforeEach(async () => {
  await resetDb();
  ctx = await makeOwnerWithProfile({}, ["Rent", "Ingredients", "Supplies"]);
  other = await makeOwnerWithProfile({}, ["Rent"]);
  await prisma.expenseCategory.update({ where: { id: ctx.categories.Rent! }, data: { costBehavior: "FIXED" } });
  await prisma.expenseCategory.update({ where: { id: ctx.categories.Ingredients! }, data: { costBehavior: "VARIABLE" } });
});
afterAll(disconnectDb);

describe("GET /insights/budget basis", () => {
  it("asks for a budget when there are no past months", async () => {
    const res = await getBudget(ctx);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ month: THIS_MONTH, basis: { months: [], capped: false }, total: { budget: 0 } });
  });

  it("averages 1, 2, then the 3 most recent months with spend, counting only reviewed records", async () => {
    await expense(ctx, "Ingredients", ago(1), 3000);
    await expense(ctx, "Ingredients", ago(1), 9999, "16", { reviewStatus: "Needs Review" });
    let res = await getBudget(ctx);
    expect(res.body.basis.months).toEqual([ago(1)]);
    expect(line(res.body, "Ingredients").recommended).toBe(3000);

    await expense(ctx, "Ingredients", ago(2), 6000);
    res = await getBudget(ctx);
    expect(res.body.basis.months).toEqual([ago(1), ago(2)]);
    expect(line(res.body, "Ingredients").recommended).toBe(4500);

    // ago(3) has no spend: it is skipped, not counted as zero.
    await expense(ctx, "Ingredients", ago(4), 0.03);
    await expense(ctx, "Supplies", ago(4), 900);
    await expense(ctx, "Ingredients", ago(5), 100000);
    res = await getBudget(ctx);
    expect(res.body.basis.months).toEqual([ago(1), ago(2), ago(4)]);
    expect(line(res.body, "Ingredients").recommended).toBe(3000.01);
    expect(line(res.body, "Supplies").recommended).toBe(300);
  });

  it("caps every variable category at the average sales, including ones FinSight classified, and leaves fixed costs whole", async () => {
    await expense(ctx, "Rent", ago(1), 8000);
    await expense(ctx, "Ingredients", ago(1), 6000);
    await expense(ctx, "Supplies", ago(1), 2000);
    await sale(ctx, ago(1), 12000);
    const res = await getBudget(ctx);
    expect(res.body.basis).toEqual({ months: [ago(1)], avgSales: 12000, capped: true });
    // Supplies was never classified by the owner: FinSight reads it as variable, so it shares the cut.
    expect(line(res.body, "Rent").recommended).toBe(8000);
    expect(line(res.body, "Ingredients").recommended).toBe(3000);
    expect(line(res.body, "Supplies").recommended).toBe(1000);
  });
});

describe("projection", () => {
  it("projects variable spend by pace and fixed spend as max(spent, budget)", async () => {
    await expense(ctx, "Rent", ago(1), 8000);
    await expense(ctx, "Ingredients", ago(1), 31000);
    await expense(ctx, "Rent", THIS_MONTH, 8000, TODAY.slice(8, 10));
    // Two purchases: a single one would stay at the budget instead of a pace.
    await expense(ctx, "Ingredients", THIS_MONTH, 60, TODAY.slice(8, 10));
    await expense(ctx, "Ingredients", THIS_MONTH, 40, TODAY.slice(8, 10));
    const res = await getBudget(ctx);
    expect(line(res.body, "Rent")).toMatchObject({ spent: 8000, projected: 8000, status: "on_track" });
    expect(line(res.body, "Ingredients")).toMatchObject({
      spent: 100,
      projected: Math.round((100 / DAY) * DAYS_IN_MONTH * 100) / 100,
    });
  });
});

describe("advice", () => {
  it("ranks a variable overspend before a fixed one and carries categoryId and amount", async () => {
    await expense(ctx, "Rent", ago(1), 8000);
    await expense(ctx, "Ingredients", ago(1), 3000);
    await expense(ctx, "Rent", THIS_MONTH, 9000, TODAY.slice(8, 10));
    await expense(ctx, "Ingredients", THIS_MONTH, 5000, TODAY.slice(8, 10));
    const res = await getBudget(ctx);
    expect(res.body.advice.slice(0, 2)).toEqual([
      expect.objectContaining({ kind: "variable_over", categoryId: ctx.categories.Ingredients, amount: 2000 }),
      expect.objectContaining({ kind: "fixed_over", categoryId: ctx.categories.Rent, amount: 1000 }),
    ]);
    expect(res.body.advice.length).toBeLessThanOrEqual(4);
  });

  it("names the earliest of the tied largest counted records behind an overspend", async () => {
    await expense(ctx, "Ingredients", ago(2), 1000);
    await expense(ctx, "Ingredients", ago(1), 6000, "20");
    await expense(ctx, "Ingredients", ago(1), 6000, "05");
    await expense(ctx, "Ingredients", ago(1), 500, "10");
    await expense(ctx, "Ingredients", ago(1), 9000, "07", { reviewStatus: "Needs Review" });
    const res = await getBudget(ctx, ctx.profile.id, ago(1));
    const day = new Date(`${ago(1)}-05T00:00:00.000Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    expect(res.body.advice).toContainEqual(expect.objectContaining({
      kind: "spike", categoryId: ctx.categories.Ingredients, amount: 6000,
      message: `One ₱6,000 Ingredients purchase on ${day} caused most of this.`,
    }));
  });
});

describe("budget planning", () => {
  const preview = (plan: object, businessProfileId = ctx.profile.id) => request(app)
    .post("/api/v1/insights/budget/preview").set(...as(ctx)).send({ businessProfileId, plan });
  const approve = (body: object) => request(app)
    .put(`/api/v1/business-profiles/${ctx.profile.id}/budgets/${THIS_MONTH}`).set(...as(ctx)).send(body);

  it("keeps one complete edit when web and mobile submit the same revision, then accepts a refreshed edit", async () => {
    const edit = (requestId: string, amount: number) => ({
      requestId, expectedRevision: 0,
      categories: [
        { categoryId: ctx.categories.Ingredients!, amount },
        { categoryId: ctx.categories.Supplies!, amount: 5000 - amount },
      ],
    });
    const web = edit("web-save-01", 3200);
    const mobile = edit("mobile-save-01", 2600);
    const responses = await Promise.all([approve(web), approve(mobile)]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    const [winner, loser] = responses[0].status === 200 ? [web, mobile] : [mobile, web];
    const current = await getBudget(ctx);
    expect(current.body).toMatchObject({ revision: 1, total: { budget: 5000 } });
    for (const { categoryId, amount } of winner.categories) {
      expect(current.body.categories).toContainEqual(expect.objectContaining({ categoryId, budget: amount }));
    }
    const refreshed = await approve({ ...loser, expectedRevision: current.body.revision, requestId: "refreshed-save" });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.revision).toBe(2);
    for (const { categoryId, amount } of loser.categories) {
      expect(refreshed.body.categories).toContainEqual(expect.objectContaining({ categoryId, budget: amount }));
    }
  });

  it("applies simultaneous retries once and rejects a changed payload with the same ID", async () => {
    const edit = { requestId: "retry-same-save", expectedRevision: 0,
      categories: [{ categoryId: ctx.categories.Ingredients!, amount: 4500.75 }] };
    const responses = await Promise.all([approve(edit), approve(edit)]);
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ revision: 1, total: { budget: 4500.75 } });
    }
    const changed = await approve({ ...edit, expectedRevision: 1,
      categories: [{ categoryId: ctx.categories.Ingredients!, amount: 4500.76 }] });
    expect(changed.status).toBe(409);
    expect(await prisma.budgetRevision.count({ where: { businessProfileId: ctx.profile.id } })).toBe(1);
    expect((await getBudget(ctx)).body.total.budget).toBe(4500.75);
  });

  it("previews without writing, rejects tampered approvals and applies a single reduction", async () => {
    await expense(ctx, "Rent", ago(1), 10000);
    await expense(ctx, "Ingredients", ago(1), 40000);
    const plan = { kind: "reduce", percent: 10 };
    const proposed = await preview(plan);
    expect(proposed.status).toBe(200);
    expect(proposed.body).toMatchObject({ month: THIS_MONTH, revision: 0, feasible: true, total: 45000 });
    expect(await prisma.budgetRevision.count()).toBe(0);
    const body = { plan, expectedRevision: 0, requestId: "budget-reduce-1", categories: proposed.body.categories };
    expect((await approve({ ...body, categories: [{ categoryId: ctx.categories.Rent, amount: 2 }] })).status).toBe(409);
    expect(await prisma.categoryBudget.count()).toBe(0);
    const result = await approve(body);
    expect(result.status).toBe(200);
    expect(result.body.total.budget).toBe(45000);
    expect(result.body.availability).toMatchObject({ protectedAmount: 10000, available: 35000 });
    expect((await approve(body)).body.revision).toBe(1);
    expect(await prisma.budgetRevision.count()).toBe(1);
  });

  it("checks funds again after an expense is recorded between preview and approval", async () => {
    await expense(ctx, "Ingredients", ago(1), 5000);
    const plan = { kind: "transfer", fromCategoryId: ctx.categories.Ingredients, toCategoryId: ctx.categories.Supplies, amount: 2000 };
    const proposed = await preview(plan);
    expect(proposed.status).toBe(200);
    expect(proposed.body.total).toBe(5000);
    await expense(ctx, "Ingredients", THIS_MONTH, 3000.01, TODAY.slice(-2));
    const result = await approve({ plan, expectedRevision: 0, requestId: "transfer-1", categories: proposed.body.categories });
    expect([400, 409]).toContain(result.status);
    expect(await prisma.categoryBudget.count()).toBe(0);
  });

  it("rejects access to another business and malformed goals", async () => {
    expect((await preview({ kind: "maintain" }, other.profile.id)).status).toBe(404);
    expect((await preview({ kind: "transfer", fromCategoryId: ctx.categories.Ingredients, toCategoryId: other.categories.Rent, amount: 1 })).status).toBe(404);
    expect((await preview({ kind: "reduce", percent: 100.01 })).status).toBe(400);
    expect((await preview({ kind: "cap", amount: 1.001 })).status).toBe(400);
  });
});

describe("PUT /business-profiles/:id/budgets/:month", () => {
  it("saves, reads back and clears an override for this month and next month", async () => {
    await expense(ctx, "Ingredients", ago(1), 3000);
    let res = await putBudgets(ctx, THIS_MONTH, [{ categoryId: ctx.categories.Ingredients!, amount: 2500 }]);
    expect(res.status).toBe(200);
    expect(line(res.body, "Ingredients")).toMatchObject({ budget: 2500, recommended: 3000, overridden: true });

    res = await putBudgets(ctx, addMonths(THIS_MONTH, 1), [{ categoryId: ctx.categories.Ingredients!, amount: 2000 }]);
    expect(line(res.body.nextMonth, "Ingredients")).toMatchObject({ budget: 2000, overridden: true });

    res = await putBudgets(ctx, THIS_MONTH, [{ categoryId: ctx.categories.Ingredients!, amount: null }]);
    expect(line(res.body, "Ingredients")).toMatchObject({ budget: 3000, overridden: false });
    expect(await prisma.categoryBudget.count()).toBe(1);
  });

  it("refuses past and far-future months", async () => {
    const cat = [{ categoryId: ctx.categories.Rent!, amount: 1 }];
    expect((await putBudgets(ctx, ago(1), cat)).status).toBe(400);
    expect((await putBudgets(ctx, addMonths(THIS_MONTH, 2), cat)).status).toBe(400);
    expect((await putBudgets(ctx, "2026-13", cat)).status).toBe(400);
  });

  it("refuses negative amounts and repeated categories", async () => {
    expect((await putBudgets(ctx, THIS_MONTH, [{ categoryId: ctx.categories.Rent!, amount: -1 }])).status).toBe(400);
    expect((await putBudgets(ctx, THIS_MONTH, [
      { categoryId: ctx.categories.Rent!, amount: 1 },
      { categoryId: ctx.categories.Rent!, amount: 2 },
    ])).status).toBe(400);
  });
});

describe("ownership isolation", () => {
  it("refuses another owner's profile on read and write", async () => {
    expect((await getBudget(other, ctx.profile.id)).status).toBe(404);
    expect((await putBudgets(other, THIS_MONTH, [{ categoryId: ctx.categories.Rent!, amount: 1 }], ctx.profile.id)).status).toBe(404);
    expect(await prisma.categoryBudget.count()).toBe(0);
  });

  it("refuses another owner's category on its own profile, writing nothing", async () => {
    const res = await putBudgets(ctx, THIS_MONTH, [
      { categoryId: ctx.categories.Rent!, amount: 1 },
      { categoryId: other.categories.Rent!, amount: 1 },
    ]);
    expect(res.status).toBe(404);
    expect(await prisma.categoryBudget.count()).toBe(0);
  });

  it("never mixes another owner's spending or overrides into a budget", async () => {
    await expense(other, "Rent", ago(1), 50000);
    await expense(other, "Rent", THIS_MONTH, 50000, TODAY.slice(8, 10));
    await putBudgets(other, THIS_MONTH, [{ categoryId: other.categories.Rent!, amount: 7 }]);
    const res = await getBudget(ctx);
    expect(res.body.total).toMatchObject({ budget: 0, spent: 0 });
    expect(res.body.categories.map((c: { categoryId: number }) => c.categoryId).sort()).toEqual(Object.values(ctx.categories).sort());
  });
});
