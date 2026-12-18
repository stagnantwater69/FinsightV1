import type { BusinessProfile, Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { activePlanLimits, monthlyLimitsFor, reserveUsage, usageCycle } from "../../src/services/usage.service";
import { buildModuleContext } from "../../src/services/aiContext.service";

vi.mock("../../src/config/prisma", () => ({ prisma: {} }));

const start = new Date("2026-12-01T03:00:00Z");
const oldEnd = new Date("2026-12-31T03:00:00Z");
const period = { startsAt: start, endsAt: new Date("2027-01-30T03:00:00Z"), isSimulated: false };
const pro = { RECEIPT_SCAN: 100, AI_CREDIT: 35, CSV_IMPORT: 30 };

describe("Pro allowances", () => {
  it("protects only paid days in the current period and batches admin lookups", async () => {
    const findMany = vi.fn(async () => [
      { userId: 1, decidedAt: start, periodDays: 30 },
      { userId: 2, decidedAt: new Date("2026-06-01"), periodDays: 30 },
    ]);
    const db = { paymentSubmission: { findMany } } as unknown as Prisma.TransactionClient;
    const plans = await activePlanLimits(db, [1, 2, 3].map(userId => ({ ...period, userId, isSimulated: userId === 3 })), start);
    expect(findMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: { userId: { in: [1, 2] }, status: "APPROVED", priceCentavos: 9900, decidedAt: { lte: start } },
    }));
    expect(plans.get(1)).toEqual({ ...pro, AI_CREDIT: 100, RECEIPT_SCAN: 150 });
    expect(plans.get(2)).toEqual(pro);
    expect(plans.get(3)).toEqual(pro);
    expect(await monthlyLimitsFor(db, 1, period, oldEnd)).toEqual(pro);
    expect(await monthlyLimitsFor(db, 1, period, period.endsAt)).toEqual({ RECEIPT_SCAN: 15, AI_CREDIT: 10, CSV_IMPORT: 2 });
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["RECEIPT_SCAN", 15, 100], ["AI_CREDIT", 10, 35], ["CSV_IMPORT", 2, 30],
  ] as const)("guards the last %s unit on both plans", async (feature, free, paid) => {
    for (const plan of ["FREE", "PLUS"] as const) {
      const limit = plan === "FREE" ? free : paid;
      const update = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(1)
        .mockResolvedValueOnce(0).mockResolvedValueOnce(0);
      const db = {
        subscription: { findUnique: async () => plan === "FREE" ? null : period },
        paymentSubmission: { findMany: async () => [] },
        $queryRaw: vi.fn().mockResolvedValueOnce([{ id: 7 }]).mockResolvedValueOnce([{ id: 8 }])
          .mockResolvedValueOnce([{ used: limit - 1, reserved: 1 }]),
        $executeRaw: update,
      } as unknown as Prisma.TransactionClient;
      const action = { userId: 1, feature, action: "test" };
      await expect(reserveUsage(db, action, start)).resolves.toMatchObject({ id: 7 });
      expect(update.mock.calls[1]!.at(-1)).toBe(limit);
      await expect(reserveUsage(db, action, start)).rejects.toMatchObject({
        status: 402, code: "PLAN_LIMIT_REACHED",
        responseDetails: { limit: { plan, feature, used: limit, limit } },
      });
      expect(update.mock.calls[3]!.at(-1)).toBe(limit);
    }
  });

  it("resets on the first in Manila independently of renewals", () => {
    const midnight = new Date("2026-12-31T16:00:00Z");
    expect(usageCycle(new Date(midnight.getTime() - 1)).resetsAt).toEqual(midnight);
    expect(usageCycle(midnight).resetsAt.toISOString()).toBe("2027-01-31T16:00:00.000Z");
  });

  it("routes local questions without a reservation and refuses AI before planning at zero credits", async () => {
    const beforeProvider = vi.fn().mockRejectedValue(new Error("limit reached"));
    const planLookups = vi.fn();
    const profile = { id: 7, userId: 1, timezone: "Asia/Manila" } as BusinessProfile;
    const ask = (question: string) => buildModuleContext(1, profile, "Dashboard", question, undefined,
      { liveChat: true, beforeProvider, planLookups });
    expect((await ask("Show my other business's sales")).localAnswer).toBeTruthy();
    expect((await ask("How did you get the 27375.23 from")).localAnswer).toBeTruthy();
    expect(beforeProvider).not.toHaveBeenCalled();
    await expect(ask("What should I review?")).rejects.toThrow("limit reached");
    expect(beforeProvider).toHaveBeenCalledOnce();
    expect(planLookups).not.toHaveBeenCalled();
  });
});
