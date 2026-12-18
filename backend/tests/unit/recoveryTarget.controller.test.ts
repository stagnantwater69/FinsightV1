import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { recoveryTarget, putSalesTarget } from "../../src/controllers/insights.controller";

const write = vi.hoisted(() => vi.fn());
const read = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/recoveryTarget.service", () => ({ getRecoveryTarget: read, setSalesTarget: write }));

function request(query: Record<string, string>) {
  const req = { user: { id: 5 }, query: { businessProfileId: "18", ...query } } as unknown as Request;
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Response;
  return recoveryTarget(req, res).then(() => res);
}

describe("Sales target input", () => {
  beforeEach(() => { write.mockReset(); });
  function save(overrides: Record<string, unknown>) {
    const body = { businessProfileId: 18, month: "2026-12", desiredProfit: 6000, ...overrides };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Response;
    return putSalesTarget({ user: { id: 5 }, body } as unknown as Request, res);
  }

  it.each([0, 6000.25, null])("uses the authenticated owner for %s", async desiredProfit => {
    await save({ desiredProfit });
    expect(write).toHaveBeenCalledWith(5, 18, "2026-12", desiredProfit, undefined);
  });

  it("accepts a weekly schedule alongside the target", async () => {
    await save({ openWeekdays: [2, 3, 7] });
    expect(write).toHaveBeenCalledWith(5, 18, "2026-12", 6000, [2, 3, 7]);
  });

  it.each([{ openWeekdays: [] }, { openWeekdays: [2, 2] }, { openWeekdays: [8] },
    { openWeekdays: [1], desiredProfit: null }, { desiredProfit: -1 }, { desiredProfit: 1.001 }, { desiredProfit: 1e10 }, { month: "2026-13" },
    { userId: 2 }, { businessProfileId: 0 }])("rejects invalid values or scope %j", async input => {
    await expect(save(input)).rejects.toBeInstanceOf(ZodError);
    expect(write).not.toHaveBeenCalled();
  });
});

describe("Recovery Target query", () => {
  beforeEach(() => { read.mockReset().mockResolvedValue({ target: 50_000 }); });

  it("passes the signed-in owner, business and month range to the service", async () => {
    const range = { startMonth: "2024-01", endMonth: "2025-02" };
    const res = await request(range);
    expect(read).toHaveBeenCalledWith(5, 18, range);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ target: 50_000 });
  });

  it.each([3, 6, 12])("accepts the %i month preset", async months => {
    await request({ months: String(months) });
    expect(read).toHaveBeenCalledWith(5, 18, months);
  });

  const invalid: Record<string, string>[] = [
    { userId: "3" }, { businessProfileId: "2147483648" }, { months: "7" }, { startMonth: "2026-01" },
    { endMonth: "2026-01" }, { startMonth: "2026-13", endMonth: "2026-01" },
    { startMonth: "2026-01", endMonth: "2026-01", months: "3" },
  ];
  it.each(invalid)("rejects an invalid query %j before reading financial data", async query => {
    await expect(request(query)).rejects.toBeInstanceOf(ZodError);
    expect(read).not.toHaveBeenCalled();
  });
});
