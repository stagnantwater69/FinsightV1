import { Prisma } from "@prisma/client";
import type { Request, Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { addFunds, listFunds } from "../../src/controllers/businessFunds.controller";

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  businessProfile: { findFirst: vi.fn() },
  businessActivity: { findFirst: vi.fn(), create: vi.fn(), findMany: vi.fn(), count: vi.fn() },
}));
vi.mock("../../src/config/prisma", () => ({
  prisma: { $transaction: (run: (tx: typeof db) => unknown) => run(db) },
}));

const body = { businessProfileId: 8, amount: 125.35, clientRequestId: "670bd48c-e262-4517-bf29-66a09499fb2f" };
const createdAt = new Date("2026-09-10T17:00:00Z");
const baselineAt = new Date("2026-09-01T00:00:00Z");
const details = { date: "2026-09-11", baselineAt: baselineAt.toISOString(), clientRequestId: body.clientRequestId };
const row = { id: 42, amount: new Prisma.Decimal(body.amount), createdAt, details };
const publicRow = { id: row.id, amount: body.amount, createdAt: createdAt.toISOString(), date: details.date };
const res = { status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Response;
const post = (changes = {}) =>
  addFunds({ user: { id: 9 }, body: { ...body, ...changes } } as unknown as Request, res);
const get = (query = {}) =>
  listFunds({ user: { id: 9 }, query: { businessProfileId: "8", ...query } } as unknown as Request, res);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers().setSystemTime(createdAt);
  db.$queryRaw.mockResolvedValue([{ timezone: "Asia/Manila", availableFundsBaselineAt: baselineAt }]);
  db.businessProfile.findFirst.mockResolvedValue({ id: 8 });
  db.businessActivity.findFirst.mockResolvedValue(null);
  db.businessActivity.create.mockResolvedValue(row);
  db.businessActivity.findMany.mockResolvedValue([row]);
  db.businessActivity.count.mockResolvedValue(3);
});
afterEach(() => { vi.useRealTimers(); });

describe("POST /records/funds", () => {
  it("locks the active business before adding one activity with the business date and baseline", async () => {
    await post();
    expect(db.$queryRaw).toHaveBeenCalledWith(expect.anything(), 8, 9);
    expect(db.$queryRaw.mock.calls[0]![0].join(" ")).toMatch(/ArchivedAt" IS NULL\s+FOR UPDATE/);
    expect(db.$queryRaw).toHaveBeenCalledBefore(db.businessActivity.findFirst);
    expect(db.businessActivity.create).toHaveBeenCalledWith(expect.objectContaining({ data: {
      businessProfileId: 8, entityType: "FUND", entityId: 8, action: "FUNDS_ADDED", label: "Business funds",
      source: "MANUAL_ENTRY", amount: row.amount, details,
    } }));
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(publicRow);
  });

  it("returns the same activity when retried and rejects a different amount for the same request", async () => {
    db.businessActivity.findFirst.mockResolvedValue(row);
    await post();
    expect(db.businessActivity.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        businessProfileId: 8, entityId: 8, entityType: "FUND", action: "FUNDS_ADDED",
        details: { path: ["clientRequestId"], equals: body.clientRequestId },
      }),
    }));
    expect(res.json).toHaveBeenCalledWith(publicRow);
    await expect(post({ amount: 123 })).rejects.toMatchObject({ status: 409 });
    expect(db.businessActivity.create).not.toHaveBeenCalled();
  });

  it("does not look up requests for inaccessible businesses", async () => {
    db.$queryRaw.mockResolvedValue([]);
    await expect(post()).rejects.toMatchObject({ status: 404 });
    expect(db.businessActivity.findFirst).not.toHaveBeenCalled();
  });

  it.each([
    { amount: 0 }, { amount: -5 }, { amount: 0.001 }, { amount: 10_000_000_000 }, { amount: "10" },
    { clientRequestId: "invalid" }, { clientRequestId: undefined }, { businessProfileId: 0 },
    { categoryId: 2 }, { userId: 9 }, { date: "2026-09-11" },
  ])("rejects %j before touching the database", async invalid => {
    await expect(post(invalid)).rejects.toBeInstanceOf(ZodError);
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("GET /records/funds", () => {
  it("limits the page and count to this business and omits private details", async () => {
    await get({ page: "2", pageSize: "2" });
    expect(db.businessProfile.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 8, userId: 9, archivedAt: null },
    }));
    const where = { businessProfileId: 8, entityId: 8, entityType: "FUND", action: "FUNDS_ADDED" };
    expect(db.businessActivity.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: 2, take: 2,
    }));
    expect(db.businessActivity.count).toHaveBeenCalledWith({ where });
    expect(res.json).toHaveBeenCalledWith({ page: 2, pageSize: 2, totalCount: 3, items: [publicRow] });
  });

  it("rejects inaccessible businesses before reading their deposits", async () => {
    db.businessProfile.findFirst.mockResolvedValue(null);
    await expect(get()).rejects.toMatchObject({ status: 404 });
    expect(db.businessActivity.findMany).not.toHaveBeenCalled();
    expect(db.businessActivity.count).not.toHaveBeenCalled();
  });

  it.each([{ page: "0" }, { pageSize: "101" }, { userId: "9" }])("rejects query %j", async query => {
    await expect(get(query)).rejects.toBeInstanceOf(ZodError);
  });
});
