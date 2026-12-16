import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { recoveryTarget } from "../../src/controllers/insights.controller";

const read = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/recoveryTarget.service", () => ({ getRecoveryTarget: read }));

function request(query: Record<string, string>) {
  const req = { user: { id: 5 }, query: { businessProfileId: "18", ...query } } as unknown as Request;
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Response;
  return recoveryTarget(req, res).then(() => res);
}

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
