import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Category splits of one receipt share its date and vendor. With the
 * vendor-based duplicate identity, two equal splits looked like duplicates of
 * each other and the second was written Flagged. Records from the same scan
 * are never duplicates of one another.
 */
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
import { disconnectDb, makeOwnerWithProfile, makeProfile, resetDb } from "../setup/testDb";

let ctx: Awaited<ReturnType<typeof makeOwnerWithProfile>>;
const AUTH = ["Authorization", "Bearer valid-token"] as const;

beforeEach(async () => {
  await resetDb();
  ctx = await makeOwnerWithProfile({}, ["Inventory", "Utilities"]);
  authUserId.value = ctx.user.authId;
});

afterAll(disconnectDb);

async function makeReadScan() {
  return prisma.receiptScan.create({
    data: {
      businessProfileId: ctx.profile.id,
      imageFile: `${ctx.profile.id}/receipt.jpg`,
      confirmationStatus: "Pending",
      processingStatus: "Complete",
    },
  });
}

function confirm(scanId: number, body: Record<string, unknown>) {
  return request(app).post(`/api/v1/records/receipts/${scanId}/confirm`).set(...AUTH).send(body);
}

describe("equal-amount splits of one receipt", () => {
  it("are not flagged as duplicates of each other", async () => {
    const scan = await makeReadScan();
    const response = await confirm(scan.id, {
      date: "2026-09-10",
      description: "Puregold run",
      vendor: "Puregold",
      amount: 1000,
      splits: [
        { categoryId: ctx.categories.Inventory, amount: 500, description: "Rice" },
        { categoryId: ctx.categories.Utilities, amount: 500, description: "LPG refill" },
      ],
    });
    expect(response.status).toBe(201);

    const records = await prisma.expenseRecord.findMany({ where: { receiptScanId: scan.id }, orderBy: { id: "asc" } });
    expect(records).toHaveLength(2);
    expect(records.map((record) => record.duplicateStatus)).toEqual(["Not a Duplicate", "Not a Duplicate"]);
    expect(records.every((record) => record.duplicateOfRecordId === null)).toBe(true);
    expect(await prisma.notification.count({ where: { type: "POSSIBLE_DUPLICATE" } })).toBe(0);
  });

  it("still flag a genuine earlier record from another source", async () => {
    await prisma.expenseRecord.create({
      data: {
        businessProfileId: ctx.profile.id,
        categoryId: ctx.categories.Inventory!,
        date: new Date("2026-09-10"),
        description: "Rice",
        vendor: "Puregold",
        amount: 500,
        source: "MANUAL_ENTRY",
      },
    });
    const scan = await makeReadScan();
    const response = await confirm(scan.id, {
      date: "2026-09-10",
      description: "Puregold run",
      vendor: "Puregold",
      amount: 500,
      splits: [{ categoryId: ctx.categories.Inventory, amount: 500, description: "Rice" }],
    });
    // The pre-save duplicate gate may answer 409 first; either outcome must
    // keep the earlier manual record as the duplicate reference.
    if (response.status === 201) {
      const record = await prisma.expenseRecord.findFirstOrThrow({ where: { receiptScanId: scan.id } });
      expect(record.duplicateStatus).toBe("Flagged");
      expect(record.duplicateOfRecordId).not.toBeNull();
    } else {
      expect(response.status).toBe(409);
    }
  });
});

describe("DELETE /api/v1/records/receipts/:id/records", () => {
  function removeReceiptRecords(scanId: number, businessProfileId = ctx.profile.id) {
    return request(app)
      .delete(`/api/v1/records/receipts/${scanId}/records`)
      .set(...AUTH)
      .query({ businessProfileId });
  }

  it("deletes all splits, preserves a different receipt, and queues source cleanup", async () => {
    const scan = await makeReadScan();
    const saved = await confirm(scan.id, {
      date: "2026-09-10",
      description: "Puregold run",
      vendor: "Puregold",
      amount: 1000,
      splits: [
        { categoryId: ctx.categories.Inventory, amount: 500, description: "Rice" },
        { categoryId: ctx.categories.Utilities, amount: 500, description: "LPG refill" },
      ],
    });
    expect(saved.status).toBe(201);
    const firstSplit = await prisma.expenseRecord.findFirstOrThrow({
      where: { receiptScanId: scan.id },
      orderBy: { id: "asc" },
    });
    const other = await prisma.receiptScan.create({
      data: {
        businessProfileId: ctx.profile.id,
        imageFile: `${ctx.profile.id}/other-receipt.jpg`,
        confirmationStatus: "Confirmed",
        processingStatus: "Complete",
      },
    });
    const follower = await prisma.expenseRecord.create({
      data: {
        businessProfileId: ctx.profile.id,
        receiptScanId: other.id,
        date: firstSplit.date,
        description: firstSplit.description,
        amount: firstSplit.amount,
        vendor: firstSplit.vendor,
        categoryId: firstSplit.categoryId,
        source: "RECEIPT_SCAN",
        duplicateStatus: "Flagged",
        duplicateOfRecordId: firstSplit.id,
      },
    });

    const deleted = await removeReceiptRecords(scan.id);
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ deleted: 2 });
    expect(await prisma.expenseRecord.count({ where: { receiptScanId: scan.id } })).toBe(0);
    expect(await prisma.expenseRecord.findUniqueOrThrow({ where: { id: follower.id } })).toMatchObject({
      receiptScanId: other.id,
      duplicateStatus: "Not a Duplicate",
      duplicateOfRecordId: null,
    });
    expect(await prisma.receiptScan.findUniqueOrThrow({ where: { id: other.id } })).toMatchObject({
      confirmationStatus: "Confirmed",
    });
    expect(await prisma.receiptPurgeJob.findMany({ where: { businessProfileId: ctx.profile.id } })).toMatchObject([
      { receiptScanId: scan.id, status: "PENDING", mode: "DELETE_SCAN" },
    ]);

    const repeated = await removeReceiptRecords(scan.id);
    expect(repeated.status).toBe(200);
    expect(repeated.body).toEqual({ deleted: 0 });
    expect(await prisma.receiptPurgeJob.count({ where: { receiptScanId: scan.id } })).toBe(1);
  });

  it("requires the owner and the matching business profile", async () => {
    const scan = await prisma.receiptScan.create({
      data: {
        businessProfileId: ctx.profile.id,
        imageFile: `${ctx.profile.id}/receipt.jpg`,
        confirmationStatus: "Confirmed",
        processingStatus: "Complete",
      },
    });
    const expense = await prisma.expenseRecord.create({
      data: {
        businessProfileId: ctx.profile.id,
        receiptScanId: scan.id,
        categoryId: ctx.categories.Inventory!,
        date: new Date("2026-09-10"),
        description: "Stock",
        amount: 100,
        source: "RECEIPT_SCAN",
      },
    });
    const anonymous = await request(app)
      .delete(`/api/v1/records/receipts/${scan.id}/records`)
      .query({ businessProfileId: ctx.profile.id });
    expect(anonymous.status).toBe(401);

    const otherProfile = await makeProfile(ctx.user.id);
    expect((await removeReceiptRecords(scan.id, otherProfile.id)).status).toBe(404);

    const otherOwner = await makeOwnerWithProfile();
    authUserId.value = otherOwner.user.authId;
    expect((await removeReceiptRecords(scan.id)).status).toBe(404);
    expect(await prisma.expenseRecord.findUnique({ where: { id: expense.id } })).not.toBeNull();
    expect(await prisma.receiptPurgeJob.count()).toBe(0);
  });

  it("rejects a pending scan without queuing deletion", async () => {
    const scan = await makeReadScan();

    expect((await removeReceiptRecords(scan.id)).status).toBe(409);
    expect(await prisma.receiptScan.findUniqueOrThrow({ where: { id: scan.id } })).toMatchObject({
      confirmationStatus: "Pending",
    });
    expect(await prisma.receiptPurgeJob.count()).toBe(0);
  });
});
