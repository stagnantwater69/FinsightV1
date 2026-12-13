import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
const authUserId = vi.hoisted(() => ({ value: "" }));
vi.mock("../../src/config/supabase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/supabase")>();
  return { ...actual, supabaseAdmin: { auth: { getUser: async () => ({ data: { user: { id: authUserId.value } }, error: null }) } } };
});

import request from "supertest";
import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { createExpenseRecord } from "../../src/services/expenseRecord.service";
import { getRecoveryInsight } from "../../src/services/insights.service";
import { disconnectDb, makeCategory, grantPlus, makeOwnerWithProfile, resetDb } from "../setup/testDb";

const AUTH = ["Authorization", "Bearer synthetic-token"] as const;
const BASE = "/api/v1/business-profiles";
const body = { name: "Money boundary store", type: "Store", operatingDays: 20, availableFunds: 0, expectedMonthlyExpenses: 0 };
let ctx: Awaited<ReturnType<typeof makeOwnerWithProfile>>;
beforeEach(async () => {
  await resetDb();
  ctx = await makeOwnerWithProfile();
  // These tests add a second business, which Free does not allow.
  await grantPlus(ctx.user.id);
  authUserId.value = ctx.user.authId;
});
afterAll(disconnectDb);

describe("business profile money over HTTP", () => {
  it.each(["availableFunds", "expectedMonthlyExpenses"] as const)("rejects rounding and overflow for %s on create and update", async (field) => {
    const initial = await prisma.businessProfile.findUniqueOrThrow({ where: { id: ctx.profile.id } });
    const count = await prisma.businessProfile.count();
    for (const value of [0.001, 10_000_000_000]) {
      const created = await request(app).post(BASE).set(...AUTH).send({ ...body, [field]: value });
      expect(created.status).toBe(400);
      expect(created.body.details.fieldErrors[field]).toBeTruthy();
      expect(await prisma.businessProfile.count()).toBe(count);
      const updated = await request(app).patch(`${BASE}/${ctx.profile.id}`).set(...AUTH).send({ [field]: value });
      expect(updated.status).toBe(400);
      expect(updated.body.details.fieldErrors[field]).toBeTruthy();
      const stored = await prisma.businessProfile.findUniqueOrThrow({ where: { id: ctx.profile.id } });
      expect(stored[field]!.toString()).toBe(initial[field]!.toString());
    }
  });

  it.each([0, 0.01, 9_999_999_999.99])("persists the exact accepted amount %s on create and update", async (amount) => {
    const created = await request(app).post(BASE).set(...AUTH).send({ ...body, availableFunds: amount, expectedMonthlyExpenses: amount });
    expect(created.status).toBe(201);
    const newProfile = await prisma.businessProfile.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(newProfile.availableFunds.toString()).toBe(String(amount));
    expect(newProfile.expectedMonthlyExpenses!.toString()).toBe(String(amount));
    const updated = await request(app).patch(`${BASE}/${ctx.profile.id}`).set(...AUTH)
      .send({ availableFunds: amount, expectedMonthlyExpenses: amount });
    expect(updated.status).toBe(200);
    const stored = await prisma.businessProfile.findUniqueOrThrow({ where: { id: ctx.profile.id } });
    expect(stored.availableFunds.toString()).toBe(String(amount));
    expect(stored.expectedMonthlyExpenses!.toString()).toBe(String(amount));
  });

  it("rejects threshold rounding and preserves the existing stored percentage", async () => {
    const initial = await prisma.businessProfile.findUniqueOrThrow({ where: { id: ctx.profile.id } });
    const updated = await request(app).patch(`${BASE}/${ctx.profile.id}`).set(...AUTH).send({ largeExpenseThresholdPercent: 25.001 });
    expect(updated.status).toBe(400);
    expect(updated.body.details.fieldErrors.largeExpenseThresholdPercent).toBeTruthy();
    expect((await prisma.businessProfile.findUniqueOrThrow({ where: { id: ctx.profile.id } })).largeExpenseThresholdPercent.toString())
      .toBe(initial.largeExpenseThresholdPercent.toString());
  });
});

describe("starter expense categories during business setup", () => {
  it("offers categories for the type and creates only the selected categories inside the new profile", async () => {
    const url = `${BASE}/starter-categories`;
    const food = await request(app).get(url).set(...AUTH).query({ type: "Food business" });
    const retail = await request(app).get(url).set(...AUTH).query({ type: "Sari-sari store" });
    expect(food.status).toBe(200);
    expect(retail.status).toBe(200);
    expect(food.body.categories).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "raw_materials", name: "Ingredients" }),
      expect.objectContaining({ key: "rent" }),
    ]));
    expect(retail.body.categories).toEqual(expect.arrayContaining([expect.objectContaining({ key: "inventory" })]));
    expect(retail.body.categories).not.toEqual(expect.arrayContaining([expect.objectContaining({ key: "raw_materials" })]));

    const created = await request(app).post(BASE).set(...AUTH).send({
      ...body, type: "Food business", starterCategoryKeys: ["raw_materials", "raw_materials"],
    });
    expect(created.status).toBe(201);
    expect(await prisma.expenseCategory.findMany({ where: { businessProfileId: created.body.id } })).toEqual([
      expect.objectContaining({ name: "Ingredients", description: "Ingredients used to prepare food for sale.", costBehavior: "UNCLASSIFIED" }),
    ]);
  });

  it("rejects a selection from another type without creating the profile", async () => {
    const before = await prisma.businessProfile.count({ where: { userId: ctx.user.id } });
    const created = await request(app).post(BASE).set(...AUTH).send({
      ...body, type: "Food business", starterCategoryKeys: ["inventory", "salaries"],
    });
    expect(created.status).toBe(400);
    expect(await prisma.businessProfile.count({ where: { userId: ctx.user.id } })).toBe(before);
  });
});

describe("\"I'm not sure yet\" monthly expense estimate", () => {
  it("stores an explicit unknown, not 0, and builds no figure on it", async () => {
    const created = await request(app).post(BASE).set(...AUTH).send({ ...body, expectedMonthlyExpenses: null });
    expect(created.status).toBe(201);
    expect(created.body.expectedMonthlyExpenses).toBeNull();
    expect((await prisma.businessProfile.findUniqueOrThrow({ where: { id: created.body.id } })).expectedMonthlyExpenses).toBeNull();

    const recovery = await getRecoveryInsight(ctx.user.id, created.body.id, 14);
    expect(recovery.status).toBe("needs_setup");
    expect(recovery.setupIssues).toContain("expected_expenses_missing");

    const expense = await createExpenseRecord(ctx.user.id, {
      businessProfileId: created.body.id,
      categoryId: (await makeCategory(created.body.id, "Stock")).id,
      date: new Date().toISOString().slice(0, 10),
      description: "Anything",
      amount: 999_999,
    });
    expect(expense.largeExpenseFlag).toBe(false);
  });

  it("switching to not sure clears existing large-expense flags, and a number can be set again", async () => {
    const expense = await createExpenseRecord(ctx.user.id, {
      businessProfileId: ctx.profile.id,
      categoryId: ctx.categories.Inventory!,
      date: new Date().toISOString().slice(0, 10),
      description: "Freezer",
      amount: 900_000,
    });
    expect(expense.largeExpenseFlag).toBe(true);

    const unsure = await request(app).patch(`${BASE}/${ctx.profile.id}`).set(...AUTH).send({ expectedMonthlyExpenses: null });
    expect(unsure.status).toBe(200);
    expect(unsure.body.expectedMonthlyExpenses).toBeNull();
    expect((await prisma.expenseRecord.findUniqueOrThrow({ where: { id: expense.id } })).largeExpenseFlag).toBe(false);

    const set = await request(app).patch(`${BASE}/${ctx.profile.id}`).set(...AUTH).send({ expectedMonthlyExpenses: 40_000 });
    expect(set.body.expectedMonthlyExpenses).toBe(40_000);
  });
});
