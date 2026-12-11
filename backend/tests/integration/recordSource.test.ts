import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

vi.mock("../../src/config/supabase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/supabase")>();
  const { fakeSupabaseAuth } = await import("../helpers/adminSession");
  return { ...actual, supabaseAdmin: { auth: fakeSupabaseAuth } };
});

const uploads = vi.hoisted(() => new Map<string, Buffer>());

vi.mock("../../src/services/storage.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/storage.service")>();
  return {
    ...actual,
    uploadCsvFileAtReference: vi.fn(async (_profileId: number, path: string, data: Buffer) => {
      uploads.set(path, data);
    }),
    signedCsvFileUrl: vi.fn(async (path: string) => uploads.has(path) ? `https://storage.example.test/csv/${path}` : null),
    signedReceiptImageUrl: vi.fn(async (path: string) => `https://storage.example.test/receipt/${path}`),
  };
});

import { app } from "../../src/app";
import { env } from "../../src/config/env";
import { prisma } from "../../src/config/prisma";
import { clearVerifiedTokenCache } from "../../src/lib/verifiedTokenCache";
import { resetRateLimits } from "../../src/middleware/rateLimit.middleware";
import { confirmImport } from "../../src/services/csvImport.service";
import { sweepRetainedCsvSources } from "../../src/services/csvSourcePurge.service";
import { signedReceiptImageUrl } from "../../src/services/storage.service";
import { sessionToken } from "../helpers/adminSession";
import { disconnectDb, makeOwnerWithProfile, makeProfile, resetDb, utcDay, utcDayString } from "../setup/testDb";

let context: Awaited<ReturnType<typeof makeOwnerWithProfile>>;
let token: string;

beforeEach(async () => {
  await resetDb();
  resetRateLimits();
  clearVerifiedTokenCache();
  vi.clearAllMocks();
  uploads.clear();
  context = await makeOwnerWithProfile({}, ["Inventory"]);
  token = sessionToken(context.user.authId);
});

afterAll(disconnectDb);

function details(recordId: number, recordType: "expense" | "sales" = "expense", options: {
  profileId?: number;
  accessToken?: string;
  cursor?: string;
  csvReview?: "true";
  csvSort?: string;
} = {}) {
  return request(app).get("/api/v1/records/source")
    .set("Authorization", `Bearer ${options.accessToken ?? token}`)
    .query({
      businessProfileId: options.profileId ?? context.profile.id,
      recordId,
      recordType,
      cursor: options.cursor,
      csvReview: options.csvReview,
      csvSort: options.csvSort,
    });
}

function makeExpense(links: { receiptScanId?: number; importBatchId?: number } = {}) {
  return prisma.expenseRecord.create({
    data: {
      businessProfileId: context.profile.id,
      categoryId: context.categories.Inventory!,
      date: utcDay(-1),
      description: "Hammer",
      amount: 50.50,
      source: links.receiptScanId ? "RECEIPT_SCAN" : links.importBatchId ? "CSV_UPLOAD" : "MANUAL_ENTRY",
      ...links,
    },
  });
}

function makeScan(first: string, profileId = context.profile.id) {
  return prisma.receiptScan.create({
    data: {
      businessProfileId: profileId,
      imageFile: `${profileId}/${first}.jpg`,
      extractedVendor: "Hardware shop",
      confirmationStatus: "Confirmed",
      processingStatus: "Complete",
    },
  });
}

describe("record source details", () => {
  it("finds the selected expense and its exact scan siblings, with the original pages in order", async () => {
    const scan = await makeScan("first-scan");
    const repeated = await makeScan("second-scan");
    await prisma.receiptScanPage.createMany({ data: [
      { receiptScanId: scan.id, pageNumber: 2, imageFile: `${context.profile.id}/second-page.png` },
      { receiptScanId: scan.id, pageNumber: 1, imageFile: `${context.profile.id}/first-scan.jpg`, processedImageFile: `${context.profile.id}/crop.jpg` },
    ] });
    const selected = await makeExpense({ receiptScanId: scan.id });
    const neighbor = await makeExpense({ receiptScanId: scan.id });
    await makeExpense({ receiptScanId: repeated.id });
    await makeExpense();

    const response = await details(selected.id).expect("Cache-Control", "private, no-store").expect(200);
    expect(response.body).toEqual({
      kind: "receipt_scan",
      sourceId: scan.id,
      title: "Hardware shop",
      selectedRecord: { id: selected.id, type: "expense", date: selected.date.toISOString(), description: "Hammer", amount: 50.5, categoryName: "Inventory" },
      records: [{ id: neighbor.id, type: "expense", date: neighbor.date.toISOString(), description: "Hammer", amount: 50.5, categoryName: "Inventory" }],
      nextCursor: null,
      files: [
        { label: "Receipt page 1", url: `https://storage.example.test/receipt/${context.profile.id}/first-scan.jpg` },
        { label: "Receipt page 2", url: `https://storage.example.test/receipt/${context.profile.id}/second-page.png` },
      ],
    });

    await prisma.receiptScan.update({ where: { id: scan.id }, data: { evidenceDeletionRequestedAt: new Date() } });
    vi.mocked(signedReceiptImageUrl).mockClear();
    const removed = await details(selected.id).expect(200);
    expect(removed.body.files).toEqual([]);
    expect(removed.body.records).toEqual(response.body.records);
    expect(signedReceiptImageUrl).not.toHaveBeenCalled();
  });

  it("limits records and file signing to the owner and supplied profile", async () => {
    const otherOwner = await makeOwnerWithProfile();
    const secondProfile = await makeProfile(context.user.id);
    const scan = await makeScan("private");
    const selected = await makeExpense({ receiptScanId: scan.id });
    await details(selected.id, "expense", { profileId: secondProfile.id }).expect(404);
    await details(selected.id, "expense", { accessToken: sessionToken(otherOwner.user.authId) }).expect(404);
    await details((await makeExpense()).id).expect(404);

    const otherScan = await makeScan("other-profile", secondProfile.id);
    await details((await makeExpense({ receiptScanId: otherScan.id })).id).expect(404);
    expect(signedReceiptImageUrl).not.toHaveBeenCalled();

    await prisma.receiptScan.update({ where: { id: scan.id }, data: { imageFile: `${secondProfile.id}/other-profile.jpg` } });
    const invalidPath = await details(selected.id).expect(200);
    expect(invalidPath.body.files).toEqual([]);
    expect(signedReceiptImageUrl).not.toHaveBeenCalled();
  });

  it("keeps repeated CSV uploads separate and returns the linked records after the original expires", async () => {
    const buffer = Buffer.from([
      "Date,Description,Amount,Type,Category",
      `${utcDayString(-1)},Hammer,50.50,Expense,Inventory`,
      `${utcDayString(-1)},Hammer sale,1250.75,Sale,`,
    ].join("\n") + "\n");
    const upload = () => confirmImport(context.user.id, {
      businessProfileId: context.profile.id,
      recordType: "mixed",
      mixedStrategy: "column",
      title: "Hardware.csv",
      originalname: "Hardware.csv",
      columnMapping: { date: "Date", description: "Description", amount: "Amount", recordType: "Type", category: "Category" },
      buffer,
    });

    const first = await upload();
    const second = await upload();
    const batches = await prisma.cSVImportBatch.findMany({ orderBy: { id: "asc" } });
    expect(batches.map((batch) => batch.id)).toEqual([first.batchId, second.batchId]);
    expect(batches[0]!.fileReference).not.toBe(batches[1]!.fileReference);
    expect([...uploads.values()]).toEqual([buffer, buffer]);

    const expense = await prisma.expenseRecord.findFirstOrThrow({ where: { importBatchId: first.batchId } });
    const sale = await prisma.salesReferenceRecord.findFirstOrThrow({ where: { importBatchId: first.batchId } });
    const response = await details(sale.id, "sales").expect(200);
    expect(response.body).toEqual({
      kind: "csv_import",
      sourceId: first.batchId,
      title: "Hardware.csv",
      selectedRecord: { id: sale.id, type: "sales", date: sale.date.toISOString(), description: "Hammer sale", amount: 1250.75, categoryName: null },
      records: [{ id: expense.id, type: "expense", date: expense.date.toISOString(), description: "Hammer", amount: 50.5, categoryName: "Inventory" }],
      nextCursor: null,
      files: [{ label: "Hardware.csv", url: `https://storage.example.test/csv/${batches[0]!.fileReference}` }],
    });
    const expenseSource = await details(expense.id).expect(200);
    expect(expenseSource.body.selectedRecord).toMatchObject({ id: expense.id, categoryName: "Inventory" });
    expect(expenseSource.body.records).toEqual([expect.objectContaining({ id: sale.id, type: "sales", categoryName: null })]);

    const cutoff = new Date(Date.now() - (env.CSV_SOURCE_RETENTION_DAYS + 1) * 86_400_000);
    await prisma.cSVImportBatch.update({ where: { id: first.batchId }, data: { completedAt: cutoff } });
    expect(await sweepRetainedCsvSources()).toBe(1);
    const expired = await details(sale.id, "sales").expect(200);
    expect(expired.body).toEqual({ ...response.body, files: [] });
    const secondSale = await prisma.salesReferenceRecord.findFirstOrThrow({ where: { importBatchId: second.batchId } });
    const stillAvailable = await details(secondSale.id, "sales").expect(200);
    expect(stillAvailable.body.files).toEqual([{ label: "Hardware.csv", url: `https://storage.example.test/csv/${batches[1]!.fileReference}` }]);
  });

  it("paginates other records by type and ID, even when the selected sale shares an expense ID", async () => {
    const batch = await prisma.cSVImportBatch.create({ data: {
      businessProfileId: context.profile.id, title: "Large upload", uploadDate: utcDay(-1), processingStatus: "COMPLETE",
    } });
    const ids = await prisma.expenseRecord.createManyAndReturn({
      data: Array.from({ length: 51 }, () => ({
        businessProfileId: context.profile.id,
        importBatchId: batch.id,
        categoryId: context.categories.Inventory!,
        date: utcDay(-1),
        description: "Same row",
        amount: 50,
        source: "CSV_UPLOAD",
      })),
      select: { id: true },
    });
    const [selected, otherSale] = await prisma.salesReferenceRecord.createManyAndReturn({
      data: ["Selected sale", "Other sale"].map((description) => ({
        businessProfileId: context.profile.id, importBatchId: batch.id, date: utcDay(-1), description, amount: 50, source: "CSV_UPLOAD",
      })),
    });

    expect(ids[0]!.id).toBe(selected!.id);
    const first = await details(selected!.id, "sales").expect(200);
    expect(first.body.records).toHaveLength(50);
    expect(first.body.records[0]).toMatchObject({ id: selected!.id, type: "expense" });
    const second = await details(selected!.id, "sales", { cursor: first.body.nextCursor }).expect(200);
    expect(second.body.records).toEqual([
      expect.objectContaining({ id: ids[50]!.id, type: "expense", categoryName: "Inventory" }),
      expect.objectContaining({ id: otherSale!.id, type: "sales" }),
    ]);
    expect(second.body.nextCursor).toBeNull();
  });

  it("summarizes the exact CSV batch and locates a selected row in every Records sort order", async () => {
    const batchData = { businessProfileId: context.profile.id, title: "Upload", uploadDate: utcDay(-1), processingStatus: "COMPLETE" } as const;
    const batch = await prisma.cSVImportBatch.create({ data: batchData });
    const unrelated = await prisma.cSVImportBatch.create({ data: batchData });
    await makeExpense({ importBatchId: unrelated.id });
    await prisma.expenseRecord.createMany({ data: Array.from({ length: 51 }, () => ({
      businessProfileId: context.profile.id, importBatchId: batch.id, source: "CSV_UPLOAD",
      categoryId: context.categories.Inventory!, date: utcDay(-2), description: "Hardware", amount: 50.5,
    })) });
    const selected = await prisma.salesReferenceRecord.create({ data: {
      businessProfileId: context.profile.id, importBatchId: batch.id, source: "CSV_UPLOAD",
      date: utcDay(-2), description: "Hammer sale E0064417", amount: 50.5,
    } });
    await prisma.salesReferenceRecord.create({ data: {
      businessProfileId: context.profile.id, importBatchId: batch.id, source: "CSV_UPLOAD",
      date: utcDay(-1), description: "Other sale", amount: 80,
    } });

    const search = (params: Record<string, string | number>) => request(app).get("/api/v1/records/search")
      .set("Authorization", `Bearer ${token}`)
      .query({ businessProfileId: context.profile.id, importBatchId: batch.id, source: "CSV_UPLOAD", includeTotal: "true", ...params });

    for (const sort of ["date_desc", "date_asc", "amount_desc", "amount_asc"]) {
      const response = await details(selected.id, "sales", { csvReview: "true", csvSort: sort }).expect(200);
      expect(response.body.csvSummary).toEqual({
        totalRows: 53, firstDate: utcDay(-2).toISOString(), lastDate: utcDay(-1).toISOString(),
        mixedTypes: true, categories: [{ id: context.categories.Inventory, name: "Inventory" }],
      });
      expect(response.body.records).toEqual([]);
      const sorted = await search({ sort, limit: 100 }).expect(200);
      const index = sorted.body.items.findIndex(({ type, id }: { type: string; id: number }) => type === "sales" && id === selected.id);
      expect(index).toBeGreaterThanOrEqual(50);
      expect(response.body.selectedPosition).toBe(index);
      const page = await search({ sort, offset: 50, limit: 50 }).expect(200);
      expect(page.body.items[index - 50]).toMatchObject({ type: "sales", id: selected.id });
    }
    const found = await search({ keyword: "e0064417", dateFrom: utcDayString(-2), dateTo: utcDayString(-2), type: "sales" }).expect(200);
    expect(found.body.totalCount).toBe(1);
    expect(found.body.items).toEqual([expect.objectContaining({ id: selected.id, type: "sales" })]);
    const filtered = await search({ categoryId: context.categories.Inventory!, limit: 50 }).expect(200);
    expect(filtered.body.totalCount).toBe(51);
  });
});
