import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
const authUserId = vi.hoisted(() => ({ value: "" }));
vi.mock("../../src/config/supabase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/supabase")>();
  return { ...actual, supabaseAdmin: { auth: { getUser: async () => ({ data: { user: { id: authUserId.value } }, error: null }) } } };
});
vi.mock("../../src/services/storage.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/storage.service")>();
  const stored = new Map<string, Buffer>();
  return {
    ...actual,
    uploadCsvFile: vi.fn(async (_profile: number, buffer: Buffer) => { stored.set("csv", buffer); return "test/activity.csv"; }),
    uploadCsvFileAtReference: vi.fn(async (ref: string, buffer: Buffer) => { stored.set(ref, buffer); return ref; }),
    downloadCsvFile: vi.fn(async (ref: string) => stored.get(ref) ?? stored.get("csv")!),
    deleteCsvFile: vi.fn(async () => true),
  };
});

import request from "supertest";
import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { resetRateLimits } from "../../src/middleware/rateLimit.middleware";
import { disconnectDb, makeOwnerWithProfile, resetDb, utcDayString } from "../setup/testDb";

/** Activity history: one entry per real change, written with the change, readable only by its owner. */
const AUTH = ["Authorization", "Bearer synthetic-token"] as const;
let ctx: Awaited<ReturnType<typeof makeOwnerWithProfile>>;

beforeEach(async () => {
  await resetDb();
  resetRateLimits();
  ctx = await makeOwnerWithProfile({}, ["Inventory", "Utilities"]);
  authUserId.value = ctx.user.authId;
});
afterAll(async () => { await disconnectDb(); });

const history = async (query = "") =>
  (await request(app).get(`/api/v1/activity-history?businessProfileId=${ctx.profile.id}${query}`).set(...AUTH)).body as {
    items: { action: string; entityId: number; amount: number | null; label: string; details: Record<string, unknown> }[];
    totalCount: number;
  };

async function addExpense(amount = 1000, description = "Coffee beans") {
  const res = await request(app).post("/api/v1/records/expenses").set(...AUTH).send({
    businessProfileId: ctx.profile.id, categoryId: ctx.categories.Inventory!, date: utcDayString(-1), description, amount,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as number;
}

describe("activity history", () => {
  it("logs one entry for an added expense", async () => {
    const id = await addExpense();
    const { items, totalCount } = await history();
    expect(totalCount).toBe(1);
    expect(items[0]).toMatchObject({ action: "EXPENSE_CREATED", entityId: id, amount: 1000, label: "Coffee beans", details: { date: utcDayString(-1) } });
  });

  it("logs one edit with only the fields that changed, and nothing for a no-op save", async () => {
    const id = await addExpense();
    const edit = await request(app).patch(`/api/v1/records/expenses/${id}`).set(...AUTH)
      .send({ amount: 1500, categoryId: ctx.categories.Utilities!, description: "Coffee beans 1kg" });
    expect(edit.status).toBe(200);
    await request(app).patch(`/api/v1/records/expenses/${id}`).set(...AUTH).send({ amount: 1500 });
    await request(app).patch(`/api/v1/records/expenses/${id}`).set(...AUTH).send({ reviewStatus: "Reviewed" });

    const { items } = await history();
    expect(items.map((item) => item.action)).toEqual(["EXPENSE_UPDATED", "EXPENSE_CREATED"]);
    expect(items[0]!.details.changes).toEqual([
      { field: "amount", from: "1000.00", to: "1500.00" },
      { field: "description", from: "Coffee beans", to: "Coffee beans 1kg" },
      { field: "category", from: "Inventory", to: "Utilities" },
    ]);
  });

  it("keeps a deleted record's entry and links an Undo to it once", async () => {
    const id = await addExpense(350, "Packaging");
    await prisma.expenseRecord.update({ where: { id }, data: { costBehaviorSnapshot: "FIXED" } });
    expect((await request(app).delete(`/api/v1/records/expenses/${id}`).set(...AUTH)).status).toBe(204);
    const restoredId = await addExpense(350, "Packaging");

    const link = { businessProfileId: ctx.profile.id, kind: "EXPENSE", deletedRecordId: id, restoredRecordId: restoredId };
    expect((await request(app).post("/api/v1/activity-history/restores").set(...AUTH).send(link)).body).toEqual({ linked: true });
    expect((await prisma.expenseRecord.findUniqueOrThrow({ where: { id: restoredId } })).costBehaviorSnapshot).toBe("FIXED");
    // A second link for the same delete changes nothing.
    expect((await request(app).post("/api/v1/activity-history/restores").set(...AUTH).send(link)).body).toEqual({ linked: true });

    const { items } = await history();
    expect(items.map((item) => item.action)).toEqual(["EXPENSE_RESTORED", "EXPENSE_DELETED", "EXPENSE_CREATED"]);
    expect(items[1]!.details).toMatchObject({ date: utcDayString(-1), category: "Inventory" });

    const trail = (await request(app).get(`/api/v1/activity-history/records/EXPENSE/${restoredId}?businessProfileId=${ctx.profile.id}`).set(...AUTH)).body;
    expect(trail.items.map((item: { action: string }) => item.action)).toEqual(["EXPENSE_CREATED", "EXPENSE_DELETED", "EXPENSE_RESTORED"]);
  });

  it("refuses to call a different record a restore", async () => {
    const id = await addExpense(350, "Packaging");
    await request(app).delete(`/api/v1/records/expenses/${id}`).set(...AUTH);
    const otherId = await addExpense(999, "Something else");
    const res = await request(app).post("/api/v1/activity-history/restores").set(...AUTH)
      .send({ businessProfileId: ctx.profile.id, kind: "EXPENSE", deletedRecordId: id, restoredRecordId: otherId });
    expect(res.status).toBe(409);
    expect((await history()).items[0]!.action).toBe("EXPENSE_CREATED");
  });

  it("logs sales the same way", async () => {
    const created = await request(app).post("/api/v1/records/sales").set(...AUTH)
      .send({ businessProfileId: ctx.profile.id, date: utcDayString(-1), description: "Daily sales", amount: 5000 });
    expect(created.status).toBe(201);
    await request(app).patch(`/api/v1/records/sales/${created.body.id}`).set(...AUTH).send({ amount: 5200 });
    await request(app).delete(`/api/v1/records/sales/${created.body.id}`).set(...AUTH);
    expect((await history("&tab=records")).items.map((item) => item.action)).toEqual(["SALE_DELETED", "SALE_UPDATED", "SALE_CREATED"]);
  });

  it("writes nothing when the change itself is rejected", async () => {
    const res = await request(app).post("/api/v1/records/expenses").set(...AUTH).send({
      businessProfileId: ctx.profile.id, categoryId: ctx.categories.Inventory!, date: utcDayString(5), description: "Future", amount: 10,
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await prisma.businessActivity.count()).toBe(0);
  });

  it("keeps each business's history to its owner", async () => {
    const id = await addExpense();
    const other = await makeOwnerWithProfile();
    authUserId.value = other.user.authId;

    expect((await request(app).get(`/api/v1/activity-history?businessProfileId=${ctx.profile.id}`).set(...AUTH)).status).toBe(404);
    expect((await request(app).get(`/api/v1/activity-history/records/EXPENSE/${id}?businessProfileId=${ctx.profile.id}`).set(...AUTH)).status).toBe(404);
    const own = await request(app).get(`/api/v1/activity-history/records/EXPENSE/${id}?businessProfileId=${other.profile.id}`).set(...AUTH);
    expect(own.body).toEqual({ items: [] });
  });

  it("shows a CSV import and its undo as one entry each", async () => {
    const file = Buffer.from([
      "Date,Description,Amount,Category",
      `${utcDayString(-1)},Rice,100,Inventory`,
      `${utcDayString(-2)},Oil,200,Inventory`,
    ].join("\n"));
    const staged = await request(app).post("/api/v1/records/csv-imports/preview").set(...AUTH)
      .field("businessProfileId", String(ctx.profile.id)).field("idempotencyKey", "activity-stage-key-1")
      .attach("file", file, { filename: "books.csv", contentType: "text/csv" });
    const confirmed = await request(app).post("/api/v1/records/csv-imports/confirm").set(...AUTH).send({
      stagedUploadId: staged.body.stagedUploadId,
      businessProfileId: ctx.profile.id,
      recordType: "expense",
      columnMapping: { date: "Date", description: "Description", amount: "Amount", category: "Category" },
      title: "Books",
      idempotencyKey: "activity-confirm-key-1",
    });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(201);
    await request(app).post(`/api/v1/records/csv-imports/batches/${confirmed.body.batchId}/undo`).set(...AUTH).send({});

    const { items } = await history();
    expect(items.map((item) => [item.action, item.label])).toEqual([["CSV_IMPORT_UNDONE", "Books"], ["CSV_IMPORTED", "Books"]]);
    expect(items[1]!.details).toMatchObject({ expenses: 2, sales: 0 });
    expect(items[0]!.details).toEqual({ deleted: 2, kept: 0 });
  });
});
