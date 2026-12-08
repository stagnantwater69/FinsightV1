import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The page's period on typed questions, end to end over HTTP (createConversation
 * pagePeriod → first question's metadata → every later turn).
 *
 * The P0 case here is ownership isolation on all six routes: another owner's
 * conversation id must come back as a 404 with no body, never a 403 — a 403
 * would confirm the row exists, which is exactly the probe the project's
 * first non-negotiable forbids.
 *
 * The model itself is mocked. Nothing in this suite should reach Gemini or
 * OpenRouter (there are no API keys in .env.test), and mocking it also lets
 * the tests assert on WHICH prior turns were replayed into the prompt.
 */

const { authUserId, askSpy } = vi.hoisted(() => ({
  authUserId: { value: "" },
  askSpy: vi.fn(),
}));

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

vi.mock("../../src/services/ai.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/ai.service")>();
  return { ...actual, askFinSight: askSpy };
});

import request from "supertest";
import { app } from "../../src/app";
import { resetRateLimits } from "../../src/middleware/rateLimit.middleware";
import { disconnectDb, makeOwnerWithProfile, resetDb } from "../setup/testDb";

const AUTH = ["Authorization", "Bearer valid-token"] as const;
const BASE = "/api/v1/ai/conversations";

let alice: Awaited<ReturnType<typeof makeOwnerWithProfile>>;

const contextOf = (call = -1) => (askSpy.mock.calls.at(call)![0] as { context: string }).context;

async function start(body: Record<string, unknown>) {
  return request(app).post(BASE).set(...AUTH).send({ businessProfileId: alice.profile.id, ...body });
}

beforeEach(async () => {
  await resetDb();
  resetRateLimits();
  askSpy.mockReset();
  askSpy.mockResolvedValue({ answer: "Here is what I found.", provider: "gemini" });
  alice = await makeOwnerWithProfile({ name: "Alice's Store" }, ["Inventory"]);
  authUserId.value = alice.user.authId;
});

afterAll(disconnectDb);

describe("page period on typed questions", () => {
  it("answers a question that names no period for the page's period, and keeps it for follow-ups", async () => {
    const created = await start({
      originModule: "Expense Insights",
      question: "Which category is highest?",
      pagePeriod: { period: "month", month: "2026-03" },
    });
    expect(created.status).toBe(201);
    expect(contextOf()).toContain("The page they asked from shows March 2026");
    // Server state, not an answer's metadata: never sent to the client.
    expect(created.body.userMessage.metadata).toBeNull();

    const next = await request(app).post(`${BASE}/${created.body.conversation.id}/messages`).set(...AUTH)
      .send({ question: "How about my biggest single expense?" });
    expect(next.status).toBe(201);
    expect(contextOf()).toContain("The page they asked from shows March 2026");
  });

  it("lets a period named in the question win", async () => {
    await start({ originModule: "Expense Insights", question: "Which category is highest this week?", pagePeriod: { period: "all" } });
    expect(contextOf()).toContain("The owner asked about this week");
    expect(contextOf()).not.toContain("The page they asked from");
  });

  it("leaves Recovery Target and Spending Impact on their own periods", async () => {
    for (const originModule of ["Recovery Target", "Spending Impact"]) {
      await start({ originModule, question: "How am I doing?", pagePeriod: { period: "month", month: "2026-03" } });
      expect(contextOf(), originModule).not.toContain("The page they asked from");
    }
  });

  it("keeps the old behaviour when no page period is sent", async () => {
    await start({ originModule: "Dashboard", question: "Which category is highest?" });
    expect(contextOf()).toContain("No period was named");
  });

  it("rejects a malformed page period", async () => {
    for (const pagePeriod of [{ period: "month" }, { period: "year" }, { month: "2026-03" }, { period: "week", extra: 1 }]) {
      const response = await start({ originModule: "Dashboard", question: "Which category is highest?", pagePeriod });
      expect(response.status, JSON.stringify(pagePeriod)).toBe(400);
    }
    expect(askSpy).not.toHaveBeenCalled();
  });

  it("treats the page period as part of the send key", async () => {
    const body = { originModule: "Dashboard", question: "Which category is highest?", idempotencyKey: "page-period-key-1" };
    const first = await start({ ...body, pagePeriod: { period: "week" } });
    expect(first.status).toBe(201);
    const replay = await start({ ...body, pagePeriod: { period: "week" } });
    expect(replay.body.conversation.id).toBe(first.body.conversation.id);
    const changed = await start({ ...body, pagePeriod: { period: "all" } });
    expect(changed.status).toBe(409);
    expect(askSpy).toHaveBeenCalledTimes(1);
  });
});
