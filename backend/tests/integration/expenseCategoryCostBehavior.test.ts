import { describe, expect, it, afterAll, beforeEach, vi } from "vitest";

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
import { disconnectDb, makeOwnerWithProfile, resetDb } from "../setup/testDb";
import { convertCostTypes } from "../../scripts/convert-cost-types";

/**
 * HTTP-level coverage for `ExpenseCategory.costBehavior`. FinSight sets
 * every category to Fixed or Variable from its name and the business type
 * (lib/expenseCostBehavior); an owner's explicit choice sticks. Older app
 * builds may still send MIXED or UNCLASSIFIED, which mean "let FinSight decide".
 */

let ctx: Awaited<ReturnType<typeof makeOwnerWithProfile>>;
const AUTH = ["Authorization", "Bearer valid-token"] as const;
const CATEGORIES_ENDPOINT = "/api/v1/records/categories";

beforeEach(async () => {
  await resetDb();
  ctx = await makeOwnerWithProfile({}, ["Inventory"]);
  authUserId.value = ctx.user.authId;
});
afterAll(disconnectDb);

async function createViaApi(body: Record<string, unknown>) {
  return request(app).post(CATEGORIES_ENDPOINT).set(...AUTH).send({ businessProfileId: ctx.profile.id, ...body });
}

describe("POST /records/categories — create", () => {
  it("sets the cost type itself when the owner gives none", async () => {
    const rent = await createViaApi({ name: "Rent" });
    expect(rent.status).toBe(201);
    expect(rent.body).toMatchObject({ costBehavior: "FIXED", costBehaviorSetBy: "finsight" });
    expect(await prisma.expenseCategory.findUniqueOrThrow({ where: { id: rent.body.id } }))
      .toMatchObject({ costBehavior: "FIXED", costBehaviorIsManual: false });

    const stock = await createViaApi({ name: "Packaging Materials" });
    expect(stock.body).toMatchObject({ costBehavior: "VARIABLE", costBehaviorSetBy: "finsight" });
  });

  it("keeps the owner's choice and marks it as theirs", async () => {
    const response = await createViaApi({ name: "Rent", costBehavior: "VARIABLE" });
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ costBehavior: "VARIABLE", costBehaviorSetBy: "owner" });
    expect(await prisma.expenseCategory.findUniqueOrThrow({ where: { id: response.body.id } }))
      .toMatchObject({ costBehavior: "VARIABLE", costBehaviorIsManual: true });
  });

  it.each(["MIXED", "UNCLASSIFIED"])("reads %s from an older app as \"let FinSight decide\" and never stores it", async (value) => {
    const response = await createViaApi({ name: "Rent", costBehavior: value });
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ costBehavior: "FIXED", costBehaviorSetBy: "finsight" });
    expect((await prisma.expenseCategory.findUniqueOrThrow({ where: { id: response.body.id } })).costBehavior).toBe("FIXED");
  });

  it("rejects an invalid costBehavior value", async () => {
    const response = await createViaApi({ name: "Rent", costBehavior: "SEMI_FIXED" });
    expect(response.status).toBe(400);
  });

  it("rejects a lowercase costBehavior value — casing must match the Prisma enum exactly", async () => {
    const response = await createViaApi({ name: "Rent", costBehavior: "fixed" });
    expect(response.status).toBe(400);
  });
});

describe("POST /records/categories/suggestions/accept", () => {
  const endpoint = `${CATEGORIES_ENDPOINT}/suggestions/accept`;
  const description = "WATER BILL COMMERCIAL";
  const vendor = "City Water";
  const accept = (businessProfileId = ctx.profile.id) =>
    request(app).post(endpoint).set(...AUTH).send({ businessProfileId, categoryKey: "water" });
  const suggest = () => request(app).post("/api/v1/ai/suggest-category").set(...AUTH).send({
    businessProfileId: ctx.profile.id, description, vendor, includeReviewChoices: true,
  });

  it("creates one category only after approval, even with competing requests and a retry", async () => {
    const businessProfileId = ctx.profile.id;
    const before = await suggest();
    expect(before.status).toBe(200);
    expect(before.body.proposal).toMatchObject({ categoryKey: "water", categoryName: "Water Expenses" });
    expect(await prisma.expenseCategory.count({ where: { businessProfileId } })).toBe(1);

    const [first, second] = await Promise.all([accept(), accept()]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(first.body).toMatchObject({
      id: expect.any(Number), name: "Water Expenses", businessProfileId, kind: "business", costBehaviorSetBy: "finsight",
    });
    expect(first.body.description ?? "").not.toContain("scanned receipt");
    expect(second.body.id).toBe(first.body.id);
    expect(await prisma.expenseCategory.count({ where: { businessProfileId } })).toBe(2);
    const retry = await accept();
    expect(retry.status).toBe(200);
    expect(retry.body.id).toBe(first.body.id);
    expect(await prisma.expenseCategory.count({ where: { businessProfileId } })).toBe(2);
    expect(await prisma.expenseRecord.count({ where: { businessProfileId } })).toBe(0);

    const next = await suggest();
    expect(next.body.suggestion).toMatchObject({ categoryId: first.body.id, source: "local" });
    expect(next.body.proposal).toBeUndefined();
  });

  it("uses a category created under an equivalent name after the proposal appeared", async () => {
    // An older business's own name for it, from before owners picked from the list.
    const existing = await prisma.expenseCategory.create({
      data: { businessProfileId: ctx.profile.id, name: "Water Bill", costBehavior: "FIXED", costBehaviorIsManual: true },
    });
    const result = await accept();
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ id: existing.id, name: "Water Bill", costBehaviorSetBy: "owner", costBehavior: "FIXED" });
    expect(await prisma.expenseCategory.count({ where: { businessProfileId: ctx.profile.id } })).toBe(2);
  });

  it("learns from saving a different category without creating the rejected proposal", async () => {
    const businessProfileId = ctx.profile.id;
    const existing = { body: await prisma.expenseCategory.create({ data: { businessProfileId, name: "Shop overhead" } }) };
    expect((await suggest()).body.proposal).toMatchObject({ categoryKey: "water" });
    const saved = await request(app).post("/api/v1/records/expenses").set(...AUTH).send({
      businessProfileId, categoryId: existing.body.id, date: "2026-01-01", description, vendor, amount: 120,
    });
    expect(saved.status).toBe(201);
    const next = await suggest();
    expect(next.body.suggestion).toMatchObject({ categoryId: existing.body.id, source: "history" });
    expect(next.body.proposal).toBeUndefined();
    expect(await prisma.expenseCategory.count({ where: { businessProfileId } })).toBe(2);
  });

  it("requires authentication and cannot reuse or create another owner's categories", async () => {
    const other = await makeOwnerWithProfile({}, ["Water Bill"]);
    const businessProfileId = other.profile.id;
    const payload = { businessProfileId, categoryKey: "water" };
    expect((await request(app).post(endpoint).send(payload)).status).toBe(401);
    expect((await accept(businessProfileId)).status).toBe(404);
    expect((await request(app).post(endpoint).set(...AUTH).send({ ...payload, categoryKey: "rent" })).status).toBe(404);
    expect(await prisma.expenseCategory.count({ where: { businessProfileId } })).toBe(1);
    const local = await accept();
    expect(local.status).toBe(200);
    expect(local.body.businessProfileId).toBe(ctx.profile.id);
    expect(local.body.id).not.toBe(other.categories["Water Bill"]);
  });

  it("rejects custom, personal and extra category data without writing", async () => {
    const businessProfileId = ctx.profile.id;
    for (const body of [{ categoryKey: "custom" }, { categoryKey: "groceries" }, { categoryKey: "water", name: "Custom" }]) {
      const result = await request(app).post(endpoint).set(...AUTH).send({ businessProfileId, ...body });
      expect(result.status).toBe(400);
    }
    expect(await prisma.expenseCategory.count({ where: { businessProfileId } })).toBe(1);
  });
});

describe("GET /records/categories — round trip", () => {
  it("returns the stored type, and reads an unconverted old row as FinSight would set it", async () => {
    const created = await createViaApi({ name: "Rent", costBehavior: "FIXED" });
    const legacy = await prisma.expenseCategory.create({
      data: { businessProfileId: ctx.profile.id, name: "Electricity", costBehavior: "MIXED" },
    });

    const list = await request(app).get(CATEGORIES_ENDPOINT).set(...AUTH).query({ businessProfileId: ctx.profile.id });

    expect(list.status).toBe(200);
    expect(list.body.find((c: { id: number }) => c.id === created.body.id).costBehavior).toBe("FIXED");
    expect(list.body.find((c: { id: number }) => c.id === legacy.id)).toMatchObject({ costBehavior: "VARIABLE", costBehaviorSetBy: "finsight" });
  });
});

describe("PATCH /records/categories/:id — update", () => {
  it("saves the owner's choice over FinSight's", async () => {
    const created = await createViaApi({ name: "Electricity" });
    expect(created.body.costBehavior).toBe("VARIABLE");

    const response = await request(app).patch(`${CATEGORIES_ENDPOINT}/${created.body.id}`).set(...AUTH).send({ costBehavior: "FIXED" });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ costBehavior: "FIXED", costBehaviorSetBy: "owner" });
    expect(await prisma.expenseCategory.findUniqueOrThrow({ where: { id: created.body.id } }))
      .toMatchObject({ costBehavior: "FIXED", costBehaviorIsManual: true });
  });

  it("refuses a rename and leaves the category as it was", async () => {
    const created = await createViaApi({ name: "Packaging Materials" });
    const renamed = await request(app).patch(`${CATEGORIES_ENDPOINT}/${created.body.id}`).set(...AUTH).send({ name: "Rent" });
    expect(renamed.status).toBe(400);
    expect(renamed.body.code).toBe("CATEGORY_RENAME_NOT_ALLOWED");
    expect(await prisma.expenseCategory.findUniqueOrThrow({ where: { id: created.body.id } }))
      .toMatchObject({ name: "Packaging Materials", costBehavior: "VARIABLE" });
  });

  it("refuses to create a name that is not on FinSight's list", async () => {
    const response = await createViaApi({ name: "asdfgh" });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("CATEGORY_NOT_IN_LIST");
  });

  it("hands the choice back to FinSight when an older app sends UNCLASSIFIED", async () => {
    const chosen = await createViaApi({ name: "Rent", costBehavior: "VARIABLE" });
    const response = await request(app).patch(`${CATEGORIES_ENDPOINT}/${chosen.body.id}`).set(...AUTH).send({ costBehavior: "UNCLASSIFIED" });
    expect(response.body).toMatchObject({ costBehavior: "FIXED", costBehaviorSetBy: "finsight" });
  });

  it("rejects an invalid costBehavior value", async () => {
    const created = await prisma.expenseCategory.create({
      data: { businessProfileId: ctx.profile.id, name: "Electricity" },
    });

    const response = await request(app)
      .patch(`${CATEGORIES_ENDPOINT}/${created.id}`)
      .set(...AUTH)
      .send({ costBehavior: "SOMETIMES" });
    expect(response.status).toBe(400);
  });

  it("returns 404 for a category belonging to another owner", async () => {
    const other = await makeOwnerWithProfile({ name: "Other Store" }, ["Supplies"]);
    const response = await request(app)
      .patch(`${CATEGORIES_ENDPOINT}/${other.categories.Supplies}`)
      .set(...AUTH)
      .send({ costBehavior: "FIXED" });
    expect(response.status).toBe(404);
  });

  it("requires authentication", async () => {
    const created = await prisma.expenseCategory.create({
      data: { businessProfileId: ctx.profile.id, name: "Electricity" },
    });
    const response = await request(app).patch(`${CATEGORIES_ENDPOINT}/${created.id}`).send({ costBehavior: "FIXED" });
    expect(response.status).toBe(401);
  });
});

describe("convert-cost-types script", () => {
  it("converts old Mixed and Not set rows once, leaves owner choices alone, and changes nothing on a rerun", async () => {
    const other = await makeOwnerWithProfile({ name: "Laundry", type: "Laundry shop" }, []);
    const [mixed, unset, water, chosen] = await Promise.all([
      prisma.expenseCategory.create({ data: { businessProfileId: ctx.profile.id, name: "Rent", costBehavior: "MIXED" } }),
      prisma.expenseCategory.create({ data: { businessProfileId: ctx.profile.id, name: "Electricity", costBehavior: "UNCLASSIFIED" } }),
      prisma.expenseCategory.create({ data: { businessProfileId: other.profile.id, name: "Water", costBehavior: "UNCLASSIFIED" } }),
      prisma.expenseCategory.create({ data: { businessProfileId: ctx.profile.id, name: "Insurance", costBehavior: "VARIABLE", costBehaviorIsManual: true } }),
    ]);

    expect(await convertCostTypes(false)).toMatchObject({ found: 3, written: 0 });
    expect((await prisma.expenseCategory.findUniqueOrThrow({ where: { id: mixed.id } })).costBehavior).toBe("MIXED");

    expect(await convertCostTypes(true)).toMatchObject({ found: 3, fixed: 1, variable: 2, written: 3 });
    const after = await prisma.expenseCategory.findMany({ where: { id: { in: [mixed.id, unset.id, water.id, chosen.id] } } });
    const byId = new Map(after.map((c) => [c.id, c.costBehavior]));
    expect(byId.get(mixed.id)).toBe("FIXED");
    expect(byId.get(unset.id)).toBe("VARIABLE");
    expect(byId.get(water.id)).toBe("VARIABLE");
    expect(byId.get(chosen.id)).toBe("VARIABLE");

    expect(await convertCostTypes(true)).toMatchObject({ found: 0, written: 0 });
  });
});
