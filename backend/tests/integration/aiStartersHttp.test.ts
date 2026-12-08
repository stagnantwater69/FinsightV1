import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * GET /ai/starters over HTTP: the real auth, validation, ownership and
 * rate-limit wiring around buildStarterQuestions. Another owner's business is
 * a 404 that starts no analytics work, never a list of fixed questions.
 */

const { authUserId, behaviorSpy } = vi.hoisted(() => ({ authUserId: { value: "" }, behaviorSpy: vi.fn() }));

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

vi.mock("../../src/services/insights.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/insights.service")>();
  behaviorSpy.mockImplementation(actual.getExpenseBehavior);
  return { ...actual, getExpenseBehavior: behaviorSpy };
});

import request from "supertest";
import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { LIMITS, resetRateLimits } from "../../src/middleware/rateLimit.middleware";
import { disconnectDb, makeOwnerWithProfile, resetDb, utcDay } from "../setup/testDb";

const AUTH = ["Authorization", "Bearer valid-token"] as const;
const PATH = "/api/v1/ai/starters";

let alice: Awaited<ReturnType<typeof makeOwnerWithProfile>>;
let mallory: Awaited<ReturnType<typeof makeOwnerWithProfile>>;

beforeEach(async () => {
  await resetDb();
  resetRateLimits();
  behaviorSpy.mockClear();
  alice = await makeOwnerWithProfile({ name: "Alice's Store" }, ["Inventory"]);
  mallory = await makeOwnerWithProfile({ name: "Mallory's Store" }, ["Inventory"]);
  authUserId.value = alice.user.authId;
});

afterAll(disconnectDb);

describe("GET /ai/starters", () => {
  it("requires sign-in", async () => {
    const response = await request(app).get(PATH).query({ businessProfileId: alice.profile.id, module: "Dashboard" });
    expect(response.status).toBe(401);
  });

  it("returns at most three unique starters for an owned business", async () => {
    const response = await request(app).get(PATH).set(...AUTH).query({ businessProfileId: alice.profile.id, module: "Dashboard" });
    expect(response.status).toBe(200);
    const texts = (response.body.starters as { id: string; text: string }[]).map((s) => s.text);
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.length).toBeLessThanOrEqual(3);
    expect(new Set(texts).size).toBe(texts.length);
  });

  it("puts records needing review first on the Dashboard", async () => {
    await prisma.expenseRecord.create({
      data: {
        businessProfileId: alice.profile.id,
        categoryId: alice.categories.Inventory!,
        date: utcDay(-1),
        description: "Rice sack",
        amount: 1200,
        source: "MANUAL_ENTRY",
        reviewStatus: "Needs Review",
      },
    });
    const response = await request(app).get(PATH).set(...AUTH).query({ businessProfileId: alice.profile.id, module: "Dashboard" });
    expect(response.body.starters[0]).toEqual({ id: "records-review", text: "Which records need checking first?" });
  });

  it("is a 404 for another owner's business and reads nothing", async () => {
    const response = await request(app).get(PATH).set(...AUTH).query({ businessProfileId: mallory.profile.id, module: "Expense Insights" });
    expect(response.status).toBe(404);
    expect(response.body.starters).toBeUndefined();
    expect(behaviorSpy).not.toHaveBeenCalled();
  });

  it("rejects a bad module, business id or period", async () => {
    for (const query of [
      { businessProfileId: alice.profile.id, module: "Payroll" },
      { businessProfileId: "abc", module: "Dashboard" },
      { businessProfileId: alice.profile.id, module: "Dashboard", period: "month" },
      { businessProfileId: alice.profile.id, module: "Dashboard", period: "year" },
    ]) {
      const response = await request(app).get(PATH).set(...AUTH).query(query);
      expect(response.status, JSON.stringify(query)).toBe(400);
    }
  });

  it("ignores a finding that is not in the owned business", async () => {
    const response = await request(app).get(PATH).set(...AUTH)
      .query({ businessProfileId: alice.profile.id, module: "Records Review", findingId: 999999 });
    expect(response.status).toBe(200);
    expect(response.body.starters.every((s: { id: string }) => s.id === "static")).toBe(true);
  });

  it("has its own read limit", async () => {
    for (let i = 0; i < LIMITS.ASK_STARTERS_READ.limit; i += 1) {
      await request(app).get(PATH).set(...AUTH).query({ businessProfileId: alice.profile.id, module: "Records Review" });
    }
    const response = await request(app).get(PATH).set(...AUTH).query({ businessProfileId: alice.profile.id, module: "Records Review" });
    expect(response.status).toBe(429);
  });
});
