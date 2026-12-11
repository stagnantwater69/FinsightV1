import { UserRole } from "@prisma/client";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/env")>();
  return {
    ...actual,
    env: { ...actual.env, GOOGLE_GEMINI_API_KEY: "test-primary", GOOGLE_GEMINI_FALLBACK_API_KEY: "test-fallback" },
  };
});

vi.mock("../../src/config/supabase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/supabase")>();
  const { fakeSupabaseAuth } = await import("../helpers/adminSession");
  return { ...actual, supabaseAdmin: { auth: fakeSupabaseAuth } };
});

import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { askFinSight, askFinSightIdentity } from "../../src/services/ai.service";
import { sessionToken } from "../helpers/adminSession";
import { disconnectDb, makeOwnerWithProfile, makeUser } from "../setup/testDb";

const USAGE_PATH = "/api/v1/admin/usage/ai";
const MODEL = "gemini-3.5-flash-001";
const RECEIPT_MODEL = "gemini-3.5-flash-lite";
const REPLY = "A private reply from Gemini.";
const INPUT = { question: "Question from owner@example.test", context: "Private receipt text" };

function geminiReply(text = REPLY) {
  return Response.json({
    modelVersion: MODEL,
    candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }],
    usageMetadata: { promptTokenCount: 37, candidatesTokenCount: 11, thoughtsTokenCount: 8 },
  });
}

beforeEach(async () => {
  await prisma.aiTokenUsage.deleteMany();
});
afterAll(disconnectDb);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Gemini usage recording", () => {
  it("stores only model metadata and counts, including the fallback-key flag", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(geminiReply())
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(Response.json({
        candidates: [{ finishReason: "STOP", content: { parts: [{ text: REPLY }] } }],
        usageMetadata: { promptTokenCount: 24, candidatesTokenCount: 5 },
      }));
    vi.stubGlobal("fetch", fetchMock);

    for (let call = 0; call < 2; call++) {
      expect(await askFinSight(INPUT)).toEqual({ answer: REPLY, provider: "gemini" });
    }

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(new Headers(fetchMock.mock.calls[2]?.[1]?.headers).get("x-goog-api-key")).toBe("test-fallback");
    await expect.poll(async () => prisma.aiTokenUsage.findMany({ orderBy: { usedFallbackKey: "asc" } })).toEqual([
      {
        id: expect.anything(), createdAt: expect.any(Date), feature: "CHAT", model: MODEL,
        inputTokens: 37, outputTokens: 11, thinkingTokens: 8, usedFallbackKey: false,
      },
      {
        id: expect.anything(), createdAt: expect.any(Date), feature: "CHAT", model: askFinSightIdentity().primaryModel,
        inputTokens: 24, outputTokens: 5, thinkingTokens: 0, usedFallbackKey: true,
      },
    ]);
  });

  it("returns the category suggestion while a usage insert is pending and tolerates its rejection", async () => {
    const { user, profile, categories } = await makeOwnerWithProfile();
    const token = sessionToken(user.authId);
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValueOnce(geminiReply(JSON.stringify({ kind: "pick", categoryId: categories.Inventory }))));
    let rejectInsert: ((error: Error) => void) | undefined;
    const write = vi.spyOn(prisma.aiTokenUsage, "create").mockImplementationOnce(() => {
      return new Promise<never>((_resolve, reject) => {
        rejectInsert = reject;
      }) as ReturnType<typeof prisma.aiTokenUsage.create>;
    });

    try {
      const response = await request(app)
        .post("/api/v1/ai/suggest-category")
        .auth(token, { type: "bearer" })
        .send({ businessProfileId: profile.id, description: "zzqx unknown thing" })
        .timeout({ deadline: 10_000 })
        .expect(200);
      expect(response.body.suggestion).toMatchObject({
        categoryId: categories.Inventory, categoryName: "Inventory", source: "ai",
      });
      expect(write).toHaveBeenCalledExactlyOnceWith({
        data: expect.objectContaining({ feature: "CATEGORY_SUGGESTION" }),
      });
    } finally {
      rejectInsert?.(new Error("usage database unavailable"));
    }

    expect(await prisma.aiTokenUsage.count()).toBe(0);
  });
});

describe("admin Gemini usage", () => {
  it("aggregates by Manila date and month and denies access to owners", async () => {
    vi.setSystemTime(new Date("2026-08-31T16:30:00Z"));
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValueOnce(geminiReply()));
    expect(await askFinSight(INPUT)).toEqual({ answer: REPLY, provider: "gemini" });

    const receipt = {
      feature: "RECEIPT_SCAN", model: RECEIPT_MODEL,
      inputTokens: 13, outputTokens: 14, thinkingTokens: 15, usedFallbackKey: false,
    } as const;
    const priorChat = {
      feature: "CHAT", model: MODEL,
      inputTokens: 1000, outputTokens: 500, thinkingTokens: 0, usedFallbackKey: false,
    } as const;
    await prisma.aiTokenUsage.createMany({
      data: [
        { ...receipt, createdAt: new Date("2026-08-02T15:59:59.999Z") },
        { ...receipt, createdAt: new Date("2026-08-02T16:00:00Z") },
        { ...priorChat, createdAt: new Date("2026-08-31T15:59:59.999Z") },
        { ...receipt, createdAt: new Date("2026-08-31T16:00:00Z") },
        { ...priorChat, inputTokens: 9, outputTokens: 10, createdAt: new Date("2026-08-31T16:10:00Z") },
      ],
    });

    const owner = await makeUser();
    const ownerToken = sessionToken(owner.authId, { aal: "aal2", totpAgoMs: 1_000 });
    await request(app).get(USAGE_PATH).expect(401);
    const denied = await request(app).get(USAGE_PATH).auth(ownerToken, { type: "bearer" }).expect(403);
    expect(denied.body.code).toBe("ADMIN_ONLY");

    const user = await makeUser();
    const admin = await prisma.user.update({ where: { id: user.id }, data: { role: UserRole.ADMIN } });
    const adminToken = sessionToken(admin.authId, { aal: "aal2", totpAgoMs: 1_000 });
    const summary = () => request(app).get(USAGE_PATH).auth(adminToken, { type: "bearer" }).expect(200);
    const chatTotals = { inputTokens: 46, outputTokens: 21, thinkingTokens: 8, calls: 2 };
    const receiptTotals = { inputTokens: 13, outputTokens: 14, thinkingTokens: 15, calls: 1 };

    await expect.poll(async () => (await summary()).body.monthlyByModel).toEqual(expect.arrayContaining([
      { model: MODEL, ...chatTotals, estimatedCostCentavos: null },
      { model: RECEIPT_MODEL, ...receiptTotals, estimatedCostCentavos: null },
    ]));

    const { body } = await summary();
    expect(body.estimatedCostCentavos).toBeNull();
    expect(body.monthlyByModel).toHaveLength(2);
    expect(body.daily).toHaveLength(30);
    expect(body.daily.filter((day: { features: unknown[] }) => day.features.length > 0)).toEqual([
      { date: "2026-08-03", features: [{ feature: "RECEIPT_SCAN", ...receiptTotals }] },
      { date: "2026-08-31", features: [{ feature: "CHAT", inputTokens: 1000, outputTokens: 500, thinkingTokens: 0, calls: 1 }] },
      { date: "2026-09-01", features: expect.arrayContaining([
        { feature: "CHAT", ...chatTotals },
        { feature: "RECEIPT_SCAN", ...receiptTotals },
      ]) },
    ]);
  });
});
