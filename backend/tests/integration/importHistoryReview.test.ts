import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
const authUserId = vi.hoisted(() => ({ value: "" }));
vi.mock("../../src/config/supabase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/supabase")>();
  return { ...actual, supabaseAdmin: { auth: { getUser: async () => ({ data: { user: { id: authUserId.value } }, error: null }) } } };
});
const stored = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("../../src/services/storage.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/storage.service")>();
  return {
    ...actual,
    uploadCsvFileAtReference: vi.fn(async (_profile: number, ref: string, buffer: Buffer) => { stored.set(ref, buffer); return ref; }),
    downloadCsvFile: vi.fn(async (ref: string) => stored.get(ref) ?? null),
    deleteCsvFile: vi.fn(async (ref: string) => stored.delete(ref)),
  };
});

import request from "supertest";
import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { resetRateLimits } from "../../src/middleware/rateLimit.middleware";
import { disconnectDb, makeOwnerWithProfile, resetDb, utcDayString } from "../setup/testDb";

/** History → review: why an import needs review, and resolving it without touching other rows. */
const AUTH = ["Authorization", "Bearer synthetic-token"] as const;
let ctx: Awaited<ReturnType<typeof makeOwnerWithProfile>>;
let keySeq = 0;

beforeEach(async () => {
  await resetDb();
  resetRateLimits();
  stored.clear();
  ctx = await makeOwnerWithProfile({}, ["Inventory"]);
  authUserId.value = ctx.user.authId;
});
afterAll(async () => { await disconnectDb(); });

async function importFile(lines: string[], title = "Books"): Promise<number> {
  keySeq += 1;
  const staged = await request(app).post("/api/v1/records/csv-imports/preview").set(...AUTH)
    .field("businessProfileId", String(ctx.profile.id)).field("idempotencyKey", `review-stage-${keySeq}`)
    .attach("file", Buffer.from(["Date,Description,Amount,Category", ...lines].join("\n")), { filename: "books.csv", contentType: "text/csv" });
  expect(staged.status, JSON.stringify(staged.body)).toBeLessThan(300);
  const confirmed = await request(app).post("/api/v1/records/csv-imports/confirm").set(...AUTH).send({
    stagedUploadId: staged.body.stagedUploadId,
    businessProfileId: ctx.profile.id,
    recordType: "expense",
    columnMapping: { date: "Date", description: "Description", amount: "Amount", category: "Category" },
    title,
    idempotencyKey: `review-confirm-${keySeq}`,
  });
  expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(201);
  return confirmed.body.batchId as number;
}

const historyPage = () => request(app).get("/api/v1/records/csv-imports/batches").set(...AUTH)
  .query({ businessProfileId: ctx.profile.id, offset: 0, pageSize: 10 });
const review = (batchId: number) => request(app).get(`/api/v1/records/csv-imports/batches/${batchId}/review`).set(...AUTH)
  .query({ businessProfileId: ctx.profile.id });
const retry = (batchId: number, row: number, body: Record<string, unknown>) =>
  request(app).post(`/api/v1/records/csv-imports/batches/${batchId}/skipped-rows/${row}/retry`).set(...AUTH)
    .send({ businessProfileId: ctx.profile.id, ...body });
const dismiss = (batchId: number, row: number, businessProfileId = ctx.profile.id) =>
  request(app).delete(`/api/v1/records/csv-imports/batches/${batchId}/skipped-rows/${row}`).set(...AUTH)
    .query({ businessProfileId });

describe("import history review", () => {
  it("says why an import needs review and lists the affected rows", async () => {
    const batchId = await importFile([
      `${utcDayString(-1)},Rice,100,Inventory`,
      `${utcDayString(-1)},Rice,100,Inventory`,
      `not-a-date,Oil,200,Inventory`,
    ]);

    const page = await historyPage();
    expect(page.status).toBe(200);
    expect(page.body.items[0].review).toMatchObject({
      summary: "1 possible duplicate and 1 invalid date",
      possibleDuplicates: 1,
      skippedRows: 1,
      duplicateImport: null,
    });

    const detail = await review(batchId);
    expect(detail.status).toBe(200);
    expect(detail.body.possibleDuplicates).toHaveLength(1);
    const [pair] = detail.body.possibleDuplicates;
    expect(pair.match).toMatchObject({ description: "Rice", amount: 100, duplicateStatus: "Not a Duplicate" });
    expect(pair.record.duplicateOfRecordId).toBe(pair.match.id);
    expect(detail.body.skippedRows).toEqual([{
      row: 4,
      reason: 'Invalid date: "not-a-date"',
      cells: { date: "not-a-date", description: "Oil", amount: "200", vendor: "", category: "Inventory" },
    }]);
    expect(detail.body.sourceAvailable).toBe(true);
  });

  it("imports a corrected skipped row once, and rejects a correction that still fails", async () => {
    const batchId = await importFile([`${utcDayString(-1)},Rice,100,Inventory`, `not-a-date,Oil,200,Inventory`]);

    const stillBad = await retry(batchId, 3, { date: "also-bad", description: "Oil", amount: "200" });
    expect(stillBad.status).toBe(422);
    expect(stillBad.body.code).toBe("CSV_ROW_INVALID");

    const fixed = await retry(batchId, 3, { date: utcDayString(-2), description: "Oil", amount: "200", category: "Inventory" });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(201);
    expect(fixed.body).toMatchObject({ recordType: "expense", duplicate: false });

    const again = await retry(batchId, 3, { date: utcDayString(-2), description: "Oil", amount: "200" });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("CSV_ROW_ALREADY_IMPORTED");
    expect(await prisma.expenseRecord.count({ where: { importBatchId: batchId, description: "Oil" } })).toBe(1);

    const batch = await prisma.cSVImportBatch.findUniqueOrThrow({ where: { id: batchId } });
    expect(batch).toMatchObject({ importedRows: 2, skippedRows: 0 });
    expect((await review(batchId)).body.skippedRows).toEqual([]);
    expect((await historyPage()).body.items[0].review.summary).toBeNull();
  });

  it("imports concurrent retries of the same row once", async () => {
    const batchId = await importFile([`not-a-date,Oil,200,Inventory`]);
    const body = { date: utcDayString(-2), description: "Oil", amount: "200" };
    const results = await Promise.all([retry(batchId, 2, body), retry(batchId, 2, body)]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    expect(await prisma.expenseRecord.count({ where: { importBatchId: batchId } })).toBe(1);
  });

  it("dismisses only the selected skipped row while preserving the original CSV and saved records", async () => {
    const batchId = await importFile([
      `${utcDayString(-1)},Rice,100,Inventory`,
      "not-a-date,Oil,200,Inventory",
      `${utcDayString(-2)},Sugar,1.234,Inventory`,
    ]);
    const originalFiles = [...stored].map(([reference, buffer]) => [reference, buffer.toString("utf8")]);
    expect(originalFiles).not.toHaveLength(0);

    expect((await dismiss(batchId, 2)).status).toBe(404);
    expect((await dismiss(batchId, 3)).status).toBe(204);
    expect((await dismiss(batchId, 3)).status).toBe(204);
    const retryRemoved = await retry(batchId, 3, { date: utcDayString(-2), description: "Oil", amount: "200" });
    expect(retryRemoved.status).toBe(409);
    expect(retryRemoved.body.code).toBe("CSV_ROW_REMOVED");

    const detail = await review(batchId);
    expect(detail.status).toBe(200);
    expect(detail.body.skippedRows).toEqual([expect.objectContaining({ row: 4 })]);
    expect(detail.body.sourceAvailable).toBe(true);
    const page = await historyPage();
    expect(page.body.items[0].review).toMatchObject({ summary: "1 invalid amount", skippedRows: 1 });
    expect(await prisma.expenseRecord.findMany({
      where: { importBatchId: batchId },
      select: { description: true },
    })).toEqual([{ description: "Rice" }]);
    expect([...stored].map(([reference, buffer]) => [reference, buffer.toString("utf8")])).toEqual(originalFiles);

    expect((await dismiss(batchId, 4)).status).toBe(204);
    expect((await review(batchId)).body.skippedRows).toEqual([]);
    expect((await historyPage()).body.items[0].review.summary).toBeNull();
  });

  it("resolves a concurrent dismissal and retry as a single outcome", async () => {
    const batchId = await importFile(["not-a-date,Oil,200,Inventory"]);
    const body = { date: utcDayString(-2), description: "Oil", amount: "200" };
    const [removed, imported] = await Promise.all([dismiss(batchId, 2), retry(batchId, 2, body)]);
    const savedCount = await prisma.expenseRecord.count({ where: { importBatchId: batchId } });
    if (removed.status === 204) {
      expect(imported.status).toBe(409);
      expect(imported.body.code).toBe("CSV_ROW_REMOVED");
      expect(savedCount).toBe(0);
    } else {
      expect(removed.status).toBe(409);
      expect(removed.body.code).toBe("CSV_ROW_ALREADY_IMPORTED");
      expect(imported.status).toBe(201);
      expect(savedCount).toBe(1);
    }
    expect((await review(batchId)).body.skippedRows).toEqual([]);
  });

  it("says when the original file is gone instead of guessing the row", async () => {
    const batchId = await importFile([`not-a-date,Oil,200,Inventory`]);
    stored.clear();
    const detail = await review(batchId);
    expect(detail.body.skippedRows[0]).toMatchObject({ row: 2, cells: null });
    expect(detail.body.sourceAvailable).toBe(false);
    const res = await retry(batchId, 2, { date: utcDayString(-2), description: "Oil", amount: "200" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("CSV_SOURCE_UNAVAILABLE");
  });

  it("deleting a confirmed duplicate row keeps the original and every other row", async () => {
    const batchId = await importFile([
      `${utcDayString(-1)},Rice,100,Inventory`,
      `${utcDayString(-1)},Rice,100,Inventory`,
      `${utcDayString(-2)},Sugar,300,Inventory`,
    ]);
    const [pair] = (await review(batchId)).body.possibleDuplicates;

    // Asking to discard the original as well must not remove it: only flagged copies go.
    const res = await request(app).post("/api/v1/records/duplicates/resolve").set(...AUTH)
      .send({ businessProfileId: ctx.profile.id, action: "discard", expenseIds: [pair.record.id, pair.match.id] });
    expect(res.status).toBe(200);
    expect(res.body.resolved).toBe(1);
    const left = await prisma.expenseRecord.findMany({ where: { importBatchId: batchId }, orderBy: { id: "asc" }, select: { id: true, description: true } });
    expect(left).toEqual([{ id: pair.match.id, description: "Rice" }, expect.objectContaining({ description: "Sugar" })]);
  });

  it("flags a second import of the same file", async () => {
    const lines = [`${utcDayString(-1)},Rice,100,Inventory`];
    const first = await importFile(lines, "January");
    const second = await importFile(lines, "January again");

    const items = (await historyPage()).body.items as { id: number; review: { summary: string; duplicateImport: unknown } }[];
    expect(items.find((item) => item.id === second)?.review).toMatchObject({
      duplicateImport: { id: first, title: "January" },
    });
    expect(items.find((item) => item.id === second)?.review.summary).toMatch(/^Same file as an earlier import/);
    expect(items.find((item) => item.id === first)?.review.duplicateImport).toBeNull();
    const detail = await review(second);
    expect(detail.body.duplicateImport).toMatchObject({ earlier: { id: first, expenses: 1 }, current: { id: second, expenses: 1 } });
  });

  it("keeps another owner out of review, retry, and dismissal", async () => {
    const batchId = await importFile([`not-a-date,Oil,200,Inventory`]);
    const mine = ctx;
    const other = await makeOwnerWithProfile();
    authUserId.value = other.user.authId;

    expect((await review(batchId)).status).toBe(404);
    expect((await request(app).get(`/api/v1/records/csv-imports/batches/${batchId}/review`).set(...AUTH)
      .query({ businessProfileId: other.profile.id })).status).toBe(404);
    expect((await retry(batchId, 2, { date: utcDayString(-2), description: "Oil", amount: "200" })).status).toBe(404);
    expect((await request(app).post(`/api/v1/records/csv-imports/batches/${batchId}/skipped-rows/2/retry`).set(...AUTH)
      .send({ businessProfileId: other.profile.id, date: utcDayString(-2), description: "Oil", amount: "200" })).status).toBe(404);
    expect((await dismiss(batchId, 2)).status).toBe(404);
    expect((await dismiss(batchId, 2, other.profile.id)).status).toBe(404);
    authUserId.value = mine.user.authId;
    expect((await review(batchId)).body.skippedRows).toEqual([expect.objectContaining({ row: 2 })]);
    expect(await prisma.expenseRecord.count({ where: { businessProfileId: mine.profile.id } })).toBe(0);
  });

  it("keeps another owner out of a receipt scan review", async () => {
    const scan = await prisma.receiptScan.create({
      data: { businessProfileId: ctx.profile.id, imageFile: "receipts/r.jpg", processingStatus: "Complete", confirmationStatus: "Confirmed" },
    });
    const mine = await request(app).get(`/api/v1/records/receipts/${scan.id}/review`).set(...AUTH).query({ businessProfileId: ctx.profile.id });
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ scan: { id: scan.id }, candidates: [], records: [] });

    const other = await makeOwnerWithProfile();
    authUserId.value = other.user.authId;
    expect((await request(app).get(`/api/v1/records/receipts/${scan.id}/review`).set(...AUTH)
      .query({ businessProfileId: other.profile.id })).status).toBe(404);
  });
});
