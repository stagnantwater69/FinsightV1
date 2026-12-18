import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Answer versions under races and at the database level (QA-owned).
 *
 * chatAnswerVersions.test.ts covers the contract one request at a time. These
 * cases cover what only shows up when requests overlap, the constraints the
 * migration adds below the service, and the replay ledger's isolation.
 */

const { authUserId, askSpy } = vi.hoisted(() => ({ authUserId: { value: "" }, askSpy: vi.fn() }));

vi.mock("../../src/config/supabase", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/config/supabase")>(),
  supabaseAdmin: { auth: { getUser: async () => ({ data: { user: { id: authUserId.value } }, error: null }) } },
}));
vi.mock("../../src/services/ai.service", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/services/ai.service")>(),
  askFinSight: askSpy,
}));

import request from "supertest";
import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { resetRateLimits } from "../../src/middleware/rateLimit.middleware";
import { regenerateAnswer } from "../../src/services/conversation.service";
import { disconnectDb, makeOwnerWithProfile, makeProfile, resetDb } from "../setup/testDb";

type Owner = Awaited<ReturnType<typeof makeOwnerWithProfile>>;
type Answer = { answer: string; provider: string };
const AUTH = ["Authorization", "Bearer synthetic-token"] as const;
const BASE = "/api/v1/ai/conversations";
let alice: Owner;
let mallory: Owner;
let answers: number;

function actAs(owner: Owner) {
  authUserId.value = owner.user.authId;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
async function start(question = "Why were my expenses higher?", idempotencyKey?: string) {
  const response = await request(app).post(BASE).set(...AUTH)
    .send({ businessProfileId: alice.profile.id, originModule: "Dashboard", question, ...(idempotencyKey ? { idempotencyKey } : {}) });
  expect(response.status).toBe(201);
  return response.body;
}
function regenerate(conversationId: number, messageId: number, key = randomUUID(), businessProfileId = alice.profile.id) {
  return request(app).post(`${BASE}/${conversationId}/messages/${messageId}/regenerate`).set(...AUTH)
    .send({ idempotencyKey: key, businessProfileId });
}
const regenerateDirect = (conversationId: number, messageId: number, key = randomUUID()) =>
  regenerateAnswer(alice.user.id, conversationId, messageId, alice.profile.id, key);
const versionsOf = (replyToId: number) => prisma.chatMessage.findMany({ where: { replyToId }, orderBy: { id: "asc" } });

beforeEach(async () => {
  await resetDb();
  resetRateLimits();
  answers = 0;
  askSpy.mockReset().mockImplementation(async () => {
    answers += 1;
    return { answer: `Answer number ${answers}.`, provider: "gemini" };
  });
  alice = await makeOwnerWithProfile({ name: "Alice's Store" });
  mallory = await makeOwnerWithProfile({ name: "Mallory's Store" });
  actAs(alice);
});
afterAll(disconnectDb);

describe("database constraints from the versions migration", () => {
  it("rejects a second active answer to one question, but allows inactive ones and unpaired legacy rows", async () => {
    const created = await start();
    const conversationId = created.conversation.id;
    const replyToId = created.userMessage.id;

    await expect(prisma.$executeRaw`
      INSERT INTO "ChatMessage" ("Conversation_ID", "Message_Role", "Message_Content", "Message_ReplyTo_ID", "Message_IsActiveVersion")
      VALUES (${conversationId}, 'assistant', 'Second active', ${replyToId}, true)
    `).rejects.toThrow(/ChatMessage_active_version_key|23505|unique/i);

    await prisma.$executeRaw`
      INSERT INTO "ChatMessage" ("Conversation_ID", "Message_Role", "Message_Content", "Message_ReplyTo_ID", "Message_IsActiveVersion")
      VALUES (${conversationId}, 'assistant', 'Inactive', ${replyToId}, false)
    `;
    // Two unpaired active rows (legacy answers the backfill could not pair) are allowed.
    await prisma.chatMessage.createMany({ data: [
      { conversationId, role: "assistant", content: "Legacy A" },
      { conversationId, role: "assistant", content: "Legacy B" },
    ] });
    expect((await versionsOf(replyToId)).map((m) => m.isActiveVersion)).toEqual([true, false]);
  });

  it("refuses an answer that points at a question in another conversation", async () => {
    const first = await start("First thread?");
    const second = await start("Second thread?");
    await expect(prisma.chatMessage.create({ data: {
      conversationId: second.conversation.id, role: "assistant", content: "Cross-thread", replyToId: first.userMessage.id,
    } })).rejects.toThrow();
    expect(await versionsOf(first.userMessage.id)).toHaveLength(1);
  });

  it("removes the answers when their question's conversation is deleted", async () => {
    const created = await start();
    await regenerate(created.conversation.id, created.assistantMessage.id).expect(201);
    await request(app).delete(`${BASE}/${created.conversation.id}`).set(...AUTH).expect(204);
    expect(await prisma.chatMessage.count()).toBe(0);
  });
});

describe("overlapping requests", () => {
  it("holds the cap when two regenerates with different keys race for the fifth slot", async () => {
    const created = await start();
    let latest = created.assistantMessage.id;
    for (let i = 0; i < 3; i += 1) latest = (await regenerate(created.conversation.id, latest)).body.assistantMessage.id;
    expect(await versionsOf(created.userMessage.id)).toHaveLength(4);

    const gates = [deferred<Answer>(), deferred<Answer>()];
    askSpy.mockImplementationOnce(() => gates[0]!.promise).mockImplementationOnce(() => gates[1]!.promise);
    const keys = [randomUUID(), randomUUID()];
    const runs = keys.map((key) => regenerateDirect(created.conversation.id, latest, key));
    try {
      // Both passed the pre-claim cap check and reached the model.
      await vi.waitFor(() => expect(askSpy).toHaveBeenCalledTimes(6));
      gates[0]!.resolve({ answer: "Racer one.", provider: "gemini" });
      gates[1]!.resolve({ answer: "Racer two.", provider: "gemini" });
      const settled = await Promise.allSettled(runs);
      const fulfilled = settled.filter((r) => r.status === "fulfilled");
      const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]!.reason).toMatchObject({ status: 409, code: "CHAT_VERSION_LIMIT" });

      const rows = await versionsOf(created.userMessage.id);
      expect(rows).toHaveLength(5);
      expect(rows.filter((m) => m.isActiveVersion)).toHaveLength(1);
      expect(await prisma.chatSendRequest.findMany({ select: { status: true, errorCode: true }, orderBy: { status: "asc" } }))
        .toEqual(expect.arrayContaining([
          { status: "COMPLETE", errorCode: null },
          { status: "FAILED", errorCode: "CHAT_VERSION_LIMIT" },
        ]));
    } finally {
      gates.forEach((gate) => gate.resolve({ answer: "late", provider: "gemini" }));
      await Promise.allSettled(runs);
    }
  });

  it("refuses a regenerate whose question stopped being the latest while the model ran", async () => {
    const created = await start();
    const gate = deferred<Answer>();
    askSpy.mockImplementationOnce(() => gate.promise);
    const run = regenerateDirect(created.conversation.id, created.assistantMessage.id);
    try {
      await vi.waitFor(() => expect(askSpy).toHaveBeenCalledTimes(2));
      await request(app).post(`${BASE}/${created.conversation.id}/messages`).set(...AUTH).send({ question: "Next?" }).expect(201);
      gate.resolve({ answer: "Too late.", provider: "gemini" });
      await expect(run).rejects.toMatchObject({ status: 409, code: "CHAT_REGENERATE_NOT_LATEST" });
      const rows = await versionsOf(created.userMessage.id);
      expect(rows.map((m) => [m.id, m.isActiveVersion])).toEqual([[created.assistantMessage.id, true]]);
    } finally {
      gate.resolve({ answer: "late", provider: "gemini" });
      await Promise.allSettled([run]);
    }
  });

  it("writes nothing when the conversation is deleted while the model runs", async () => {
    const created = await start();
    const key = randomUUID();
    const gate = deferred<Answer>();
    askSpy.mockImplementationOnce(() => gate.promise);
    const run = regenerateDirect(created.conversation.id, created.assistantMessage.id, key);
    try {
      await vi.waitFor(() => expect(askSpy).toHaveBeenCalledTimes(2));
      await request(app).delete(`${BASE}/${created.conversation.id}`).set(...AUTH).expect(204);
      gate.resolve({ answer: "Orphan.", provider: "gemini" });
      await expect(run).rejects.toMatchObject({ status: 409, code: "CHAT_SEND_CONVERSATION_DELETED" });
      expect(await prisma.chatMessage.count()).toBe(0);
      const status = await request(app).get(`/api/v1/ai/send-requests/${key}`).set(...AUTH).query({ businessProfileId: alice.profile.id });
      expect(status.status).toBe(200);
      expect(JSON.stringify(status.body)).not.toContain("Orphan.");
    } finally {
      gate.resolve({ answer: "late", provider: "gemini" });
      await Promise.allSettled([run]);
    }
  });
});

describe("replay ledger isolation", () => {
  it("does not show a regenerate result to another owner or under another business", async () => {
    const created = await start();
    const key = randomUUID();
    await regenerate(created.conversation.id, created.assistantMessage.id, key).expect(201);
    const otherBusiness = await makeProfile(alice.user.id, { name: "Alice's Second Store" });

    const lookups: Array<[Owner, number]> = [[mallory, mallory.profile.id], [mallory, alice.profile.id], [alice, otherBusiness.id]];
    for (const [actor, businessProfileId] of lookups) {
      actAs(actor);
      const scope = { clientKey: randomUUID(), revision: 1 };
      await request(app).post("/api/v1/ai/selection").set(...AUTH)
        .send({ ...scope, businessProfileId: actor === mallory ? mallory.profile.id : businessProfileId }).expect(204);
      const status = await request(app).get(`/api/v1/ai/send-requests/${key}`).set(...AUTH).query({ ...scope, businessProfileId });
      expect(status.status).toBe(404);
      expect(JSON.stringify(status.body)).not.toContain("Answer number");
    }

    // Mallory reusing Alice's key on her own conversation gets her own fresh result, not Alice's.
    actAs(mallory);
    const mine = await request(app).post(BASE).set(...AUTH)
      .send({ businessProfileId: mallory.profile.id, originModule: "Dashboard", question: "Mallory's question?" });
    const reused = await regenerate(mine.body.conversation.id, mine.body.assistantMessage.id, key, mallory.profile.id);
    expect(reused.status).toBe(201);
    expect(reused.body.conversation.id).toBe(mine.body.conversation.id);
    expect(reused.body.replyToId).toBe(mine.body.userMessage.id);
  });

  it("never replays a send's stored result as a regenerate", async () => {
    const key = randomUUID();
    const created = await start("Keyed question?", key);
    const calls = askSpy.mock.calls.length;
    const reused = await regenerate(created.conversation.id, created.assistantMessage.id, key);
    expect(reused.status).toBe(409);
    expect(reused.body.code).toBe("CHAT_SEND_KEY_CONFLICT");
    expect(askSpy.mock.calls.length).toBe(calls);
    expect(await versionsOf(created.userMessage.id)).toHaveLength(1);
  });

  it("leaves no ledger row for a refused regenerate", async () => {
    const created = await start();
    await request(app).post(`${BASE}/${created.conversation.id}/messages`).set(...AUTH).send({ question: "Next?" }).expect(201);
    const before = await prisma.chatSendRequest.count();

    expect((await regenerate(created.conversation.id, created.assistantMessage.id)).status).toBe(409);
    expect((await regenerate(created.conversation.id, created.userMessage.id)).status).toBe(404);
    actAs(mallory);
    expect((await regenerate(created.conversation.id, created.assistantMessage.id, randomUUID(), mallory.profile.id)).status).toBe(404);

    expect(await prisma.chatSendRequest.count()).toBe(before);
  });
});
