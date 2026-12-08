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
    uploadCsvFile: vi.fn(async (_profile: number, buffer: Buffer) => { stored.set("csv", buffer); return "test/undo.csv"; }),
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

/** "Undo this import": removes one import's records, keeping ones the owner edited unless asked. */
const AUTH = ["Authorization", "Bearer synthetic-token"] as const;
let ctx: Awaited<ReturnType<typeof makeOwnerWithProfile>>;

beforeEach(async () => {
  await resetDb();
  resetRateLimits();
  ctx = await makeOwnerWithProfile({}, ["Inventory"]);
  authUserId.value = ctx.user.authId;
});
afterAll(async () => { await disconnectDb(); });

async function importThreeExpenses(): Promise<number> {
  const file = Buffer.from([
    "Date,Description,Amount,Category",
    `${utcDayString(-1)},Rice,100,Inventory`,
    `${utcDayString(-2)},Oil,200,Inventory`,
    `${utcDayString(-3)},Sugar,300,Inventory`,
  ].join("\n"));
  const staged = await request(app).post("/api/v1/records/csv-imports/preview").set(...AUTH)
    .field("businessProfileId", String(ctx.profile.id)).field("idempotencyKey", "undo-stage-key-1")
    .attach("file", file, { filename: "books.csv", contentType: "text/csv" });
  const confirmed = await request(app).post("/api/v1/records/csv-imports/confirm").set(...AUTH).send({
    stagedUploadId: staged.body.stagedUploadId,
    businessProfileId: ctx.profile.id,
    recordType: "expense",
    columnMapping: { date: "Date", description: "Description", amount: "Amount", category: "Category" },
    title: "Books",
    idempotencyKey: "undo-confirm-key-1",
  });
  expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(201);
  return confirmed.body.batchId as number;
}

describe("undo a CSV import", () => {
  it("keeps the record the owner edited unless asked, then removes it too", async () => {
    const batchId = await importThreeExpenses();
    const rice = await prisma.expenseRecord.findFirstOrThrow({ where: { importBatchId: batchId, description: "Rice" } });
    const edited = await request(app).patch(`/api/v1/records/expenses/${rice.id}`).set(...AUTH).send({ amount: 120 });
    expect(edited.status).toBe(200);

    const preview = await request(app).get(`/api/v1/records/csv-imports/batches/${batchId}/undo`).set(...AUTH);
    expect(preview.body).toMatchObject({ records: 3, editedRecords: 1 });

    const first = await request(app).post(`/api/v1/records/csv-imports/batches/${batchId}/undo`).set(...AUTH).send({});
    expect(first.body).toMatchObject({ deleted: 2, kept: 1, status: "Partly undone" });
    expect(await prisma.expenseRecord.findMany({ where: { importBatchId: batchId }, select: { id: true } })).toEqual([{ id: rice.id }]);

    const second = await request(app).post(`/api/v1/records/csv-imports/batches/${batchId}/undo`).set(...AUTH).send({ includeEdited: true });
    expect(second.body).toMatchObject({ deleted: 1, kept: 0, status: "Undone" });
    expect(await prisma.expenseRecord.count({ where: { importBatchId: batchId } })).toBe(0);
    expect((await prisma.cSVImportBatch.findUniqueOrThrow({ where: { id: batchId } })).status).toBe("Undone");
  });

  it("does not let another account see or undo the import", async () => {
    const batchId = await importThreeExpenses();
    const other = await makeOwnerWithProfile();
    authUserId.value = other.user.authId;

    expect((await request(app).get(`/api/v1/records/csv-imports/batches/${batchId}/undo`).set(...AUTH)).status).toBe(404);
    expect((await request(app).post(`/api/v1/records/csv-imports/batches/${batchId}/undo`).set(...AUTH).send({ includeEdited: true })).status).toBe(404);
    expect(await prisma.expenseRecord.count({ where: { importBatchId: batchId } })).toBe(3);
  });

  it("refuses while the import is still processing", async () => {
    const batchId = await importThreeExpenses();
    await prisma.cSVImportBatch.update({ where: { id: batchId }, data: { processingStatus: "PROCESSING" } });

    const res = await request(app).post(`/api/v1/records/csv-imports/batches/${batchId}/undo`).set(...AUTH).send({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("CSV_IMPORT_NOT_FINISHED");
    expect(await prisma.expenseRecord.count({ where: { importBatchId: batchId } })).toBe(3);
  });
});
