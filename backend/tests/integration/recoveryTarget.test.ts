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

describe("GET /insights/recovery-target", () => {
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
