import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../src/config/prisma";
import { MONTHLY_LIMITS, BUSINESS_PROFILE_LIMITS } from "../../src/config/plans";
import {
  assertBusinessProfileCapacity,
  consumeUsage,
  ownerUsageSummary,
  reserveUsage,
  reserveUsageNow,
  settleUsage,
  settleUsageNow,
  usageCycle,
} from "../../src/services/usage.service";
import { disconnectDb, makeProfile, makeUser, resetDb } from "../setup/testDb";

const FREE_AI = MONTHLY_LIMITS.FREE.AI_CREDIT;

async function counters(userId: number) {
  const row = await prisma.subscriptionUsage.findFirst({ where: { userId, feature: "AI_CREDIT" } });
  return { used: row?.used ?? 0, reserved: row?.reserved ?? 0 };
}

function errorCode(error: unknown) {
  return (error as { code?: string }).code;
}

beforeEach(resetDb);
afterAll(disconnectDb);

describe("usageCycle", () => {
  it("starts the month at Manila midnight, not UTC midnight", () => {
    // 2026-12-31 16:30 UTC is already 1 January 00:30 in Manila.
    const cycle = usageCycle(new Date("2026-12-31T16:30:00Z"));
    expect(cycle.cycleStart.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(cycle.resetsAt.toISOString()).toBe("2027-01-31T16:00:00.000Z");
    const before = usageCycle(new Date("2026-12-31T15:59:59Z"));
    expect(before.cycleStart.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(before.resetsAt.toISOString()).toBe("2026-12-31T16:00:00.000Z");
  });
});

describe("reserveUsage", () => {
  it("never lets concurrent requests take more than the limit", async () => {
    const user = await makeUser();
    const attempts = FREE_AI + 8;
    const results = await Promise.allSettled(
      Array.from({ length: attempts }, (_, index) =>
        reserveUsageNow({ userId: user.id, feature: "AI_CREDIT", action: "test", key: `k${index}` }),
      ),
    );
    const taken = results.filter((result) => result.status === "fulfilled").length;
    const refused = results.filter((result) => result.status === "rejected");
    expect(taken).toBe(FREE_AI);
    expect(refused).toHaveLength(attempts - FREE_AI);
    for (const result of refused) expect(errorCode((result as PromiseRejectedResult).reason)).toBe("PLAN_LIMIT_REACHED");
    expect(await counters(user.id)).toEqual({ used: 0, reserved: FREE_AI });
    // A refused reservation leaves no row behind.
    expect(await prisma.usageReservation.count({ where: { userId: user.id } })).toBe(FREE_AI);
  });

  it("reuses the reservation for a retried key and refuses the key with a different payload", async () => {
    const user = await makeUser();
    const action = { userId: user.id, feature: "AI_CREDIT" as const, action: "chat.create", key: "same", input: { q: "a" } };
    const first = await reserveUsageNow(action);
    const second = await reserveUsageNow(action);
    expect(second).toEqual({ id: first.id, reused: true });
    expect(await counters(user.id)).toEqual({ used: 0, reserved: 1 });
    await expect(reserveUsageNow({ ...action, input: { q: "b" } })).rejects.toMatchObject({ code: "USAGE_KEY_CONFLICT" });
  });

  it("scopes keys to the action, so one client key cannot cover two actions", async () => {
    const user = await makeUser();
    const base = { userId: user.id, feature: "AI_CREDIT" as const, key: "k" };
    const a = await reserveUsageNow({ ...base, action: "chat.create" });
    const b = await reserveUsageNow({ ...base, action: "chat.append" });
    expect(a.id).not.toBe(b.id);
    expect(await counters(user.id)).toEqual({ used: 0, reserved: 2 });
  });

  it("applies Plus limits while the subscription runs, and Free limits from the moment it ends, with no job", async () => {
    const user = await makeUser();
    const now = Date.now();
    await prisma.subscription.create({
      data: { userId: user.id, startsAt: new Date(now - 10 * 86_400_000), endsAt: new Date(now + 60_000) },
    });
    for (let index = 0; index < FREE_AI + 2; index += 1) {
      await prisma.$transaction((tx) => consumeUsage(tx, { userId: user.id, feature: "AI_CREDIT", action: "test" }));
    }
    expect(await counters(user.id)).toEqual({ used: FREE_AI + 2, reserved: 0 });

    // Expired a second ago: counters are kept and the Free limit applies, so nothing more is allowed.
    await prisma.subscription.update({ where: { userId: user.id }, data: { endsAt: new Date(Date.now() - 1_000) } });
    await expect(
      prisma.$transaction((tx) => consumeUsage(tx, { userId: user.id, feature: "AI_CREDIT", action: "test" })),
    ).rejects.toMatchObject({ code: "PLAN_LIMIT_REACHED", status: 402 });
    const summary = await ownerUsageSummary(user.id);
    expect(summary.plan).toBe("FREE");
    expect(summary.features.find((f) => f.feature === "AI_CREDIT")).toMatchObject({ used: FREE_AI + 2, limit: FREE_AI });
  });

  it("rolls the reservation back with the caller's transaction", async () => {
    const user = await makeUser();
    await expect(
      prisma.$transaction(async (tx) => {
        await reserveUsage(tx, { userId: user.id, feature: "AI_CREDIT", action: "test", key: "rollback" });
        throw new Error("caller failed");
      }),
    ).rejects.toThrow("caller failed");
    expect(await counters(user.id)).toEqual({ used: 0, reserved: 0 });
    expect(await prisma.usageReservation.count()).toBe(0);
  });
});

describe("settleUsage", () => {
  it("settles once: a second commit or a later refund changes nothing", async () => {
    const user = await makeUser();
    const { id } = await reserveUsageNow({ userId: user.id, feature: "AI_CREDIT", action: "test", key: "x" });
    expect(await settleUsageNow(id, "commit", "answered")).toBe(true);
    expect(await settleUsageNow(id, "commit", "answered")).toBe(false);
    expect(await settleUsageNow(id, "refund", "late")).toBe(false);
    expect(await counters(user.id)).toEqual({ used: 1, reserved: 0 });
  });

  it("refunds concurrently at most once", async () => {
    const user = await makeUser();
    const { id } = await reserveUsageNow({ userId: user.id, feature: "AI_CREDIT", action: "test", key: "y" });
    const results = await Promise.all(Array.from({ length: 6 }, () => settleUsageNow(id, "refund", "unavailable")));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await counters(user.id)).toEqual({ used: 0, reserved: 0 });
  });

  it("settles against the reservation's own month after the cycle has turned", async () => {
    const user = await makeUser();
    const december = new Date("2026-12-15T04:00:00Z");
    const { id } = await prisma.$transaction((tx) =>
      reserveUsage(tx, { userId: user.id, feature: "AI_CREDIT", action: "test", key: "old" }, december),
    );
    await prisma.$transaction((tx) => settleUsage(tx, id, "commit", "late"));
    const rows = await prisma.subscriptionUsage.findMany({ where: { userId: user.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ used: 1, reserved: 0 });
    expect(rows[0]!.cycleStart.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });
});

describe("assertBusinessProfileCapacity", () => {
  it("lets only one of two concurrent creations past a Free owner's limit", async () => {
    const user = await makeUser();
    expect(BUSINESS_PROFILE_LIMITS.FREE).toBe(1);
    const create = () =>
      prisma.$transaction(async (tx) => {
        await assertBusinessProfileCapacity(tx, user.id, "create");
        await tx.businessProfile.create({
          data: {
            userId: user.id,
            name: "Shop",
            type: "Sari-Sari Store",
            availableFunds: 0,
            expectedMonthlyExpenses: 0,
            operatingDays: 25,
            largeExpenseThresholdPercent: 25,
            availableFundsBaselineAt: new Date(),
            availableFundsBaselineDate: new Date("2026-12-01T00:00:00Z"),
          },
        });
      });
    const results = await Promise.allSettled([create(), create(), create()]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.businessProfile.count({ where: { userId: user.id } })).toBe(1);
  });

  it("counts archived profiles and refuses restoring beyond the limit, but leaves existing ones alone", async () => {
    const user = await makeUser();
    await makeProfile(user.id);
    const archived = await makeProfile(user.id);
    await prisma.businessProfile.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });
    await expect(prisma.$transaction((tx) => assertBusinessProfileCapacity(tx, user.id, "create")))
      .rejects.toMatchObject({ code: "PLAN_LIMIT_REACHED" });
    await expect(prisma.$transaction((tx) => assertBusinessProfileCapacity(tx, user.id, "restore")))
      .rejects.toMatchObject({ code: "PLAN_LIMIT_REACHED" });
  });
});
