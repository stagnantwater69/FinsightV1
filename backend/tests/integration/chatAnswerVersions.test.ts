import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Ask FinSight answer versions: regenerate-in-place and the version switcher.
 *
 * The model is mocked as in aiConversationHttp.test.ts, which also lets these
 * tests read the prior turns and the regenerate hint each call received.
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
async function start(question = "Why were my expenses higher?") {
  const response = await request(app).post(BASE).set(...AUTH)
    .send({ businessProfileId: alice.profile.id, originModule: "Dashboard", question });
  expect(response.status).toBe(201);
  return response.body;
}
async function append(conversationId: number, question: string) {
  const response = await request(app).post(`${BASE}/${conversationId}/messages`).set(...AUTH).send({ question });
  expect(response.status).toBe(201);
  return response.body;
}
function regenerate(conversationId: number, messageId: number, key = randomUUID(), businessProfileId = alice.profile.id) {
  return request(app).post(`${BASE}/${conversationId}/messages/${messageId}/regenerate`).set(...AUTH)
    .send({ idempotencyKey: key, businessProfileId });
}
function activate(conversationId: number, messageId: number, businessProfileId = alice.profile.id) {
  return request(app).patch(`${BASE}/${conversationId}/messages/${messageId}/active`).set(...AUTH).send({ businessProfileId });
}
const detail = (conversationId: number) => request(app).get(`${BASE}/${conversationId}`).set(...AUTH);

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

describe("answers linked to their question", () => {
  it("stores replyToId on both send paths and reports a single version", async () => {
    const created = await start();
    const appended = await append(created.conversation.id, "Which category moved?");
    for (const sent of [created, appended]) {
      expect(sent.assistantMessage).toMatchObject({ replyToId: sent.userMessage.id, versionIndex: 1, versionCount: 1 });
      expect(sent.assistantMessage).not.toHaveProperty("versions");
      expect(sent.userMessage).toMatchObject({ replyToId: null, versionIndex: 1, versionCount: 1 });
      expect(await prisma.chatMessage.findUnique({ where: { id: sent.assistantMessage.id } }))
        .toMatchObject({ replyToId: sent.userMessage.id, isActiveVersion: true });
    }
  });
});

describe("regenerate", () => {
  it("adds an active version, retires the old one and returns the contract fields", async () => {
    const created = await start();
    const first = created.assistantMessage;
    const response = await regenerate(created.conversation.id, first.id);

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      kind: "regenerate",
      replyToId: created.userMessage.id,
      provider: "gemini",
      detectedAmount: null,
      conversation: { id: created.conversation.id },
      assistantMessage: { role: "assistant", content: "Answer number 2.", replyToId: created.userMessage.id, versionIndex: 2, versionCount: 2 },
    });
    expect(response.body.assistantMessage.versions.map((v: { id: number; content: string }) => [v.id, v.content]))
      .toEqual([[first.id, "Answer number 1."], [response.body.assistantMessage.id, "Answer number 2."]]);
    expect(new Date(response.body.conversation.lastMessageAt).getTime())
      .toBeGreaterThanOrEqual(new Date(created.conversation.lastMessageAt).getTime());
    expect(await prisma.chatMessage.findUnique({ where: { id: first.id } })).toMatchObject({ isActiveVersion: false });

    const regenerateCall = askSpy.mock.calls[1]![0];
    expect(regenerateCall.question).toBe("Why were my expenses higher?");
    expect(regenerateCall.priorTurns).toEqual([]);
    expect(regenerateCall.regenerate).toEqual({ previousAnswers: ["Answer number 1."] });
    expect(askSpy.mock.calls[0]![0]).not.toHaveProperty("regenerate");

    const loaded = await detail(created.conversation.id);
    expect(loaded.body.messages.map((m: { id: number }) => m.id)).toEqual([created.userMessage.id, response.body.assistantMessage.id]);
    expect(loaded.body.messages[1]).toMatchObject({ versionIndex: 2, versionCount: 2 });
  });

  it("uses only the active turns before the question as history", async () => {
    const created = await start("Which expenses changed?");
    await regenerate(created.conversation.id, created.assistantMessage.id).expect(201);
    // Not "What about my sales?": that is answered locally and never reaches the provider.
    const followUp = await append(created.conversation.id, "Why did my sales drop?");
    await regenerate(created.conversation.id, followUp.assistantMessage.id).expect(201);
    expect(askSpy.mock.calls[3]![0].priorTurns).toEqual([{ question: "Which expenses changed?", answer: "Answer number 2." }]);
    expect(askSpy.mock.calls[3]![0].regenerate).toEqual({ previousAnswers: ["Answer number 3."] });
  });

  it("stores the unavailable fallback as a version, as a send does", async () => {
    const created = await start();
    askSpy.mockResolvedValueOnce({ answer: "FinSight can't answer right now.", provider: "unavailable" });
    const response = await regenerate(created.conversation.id, created.assistantMessage.id);
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ provider: "unavailable", assistantMessage: { versionIndex: 2, versionCount: 2 } });
  });

  it("holds the cap of five answers per question", async () => {
    const created = await start();
    let latest = created.assistantMessage.id;
    for (let version = 2; version <= 5; version += 1) {
      const response = await regenerate(created.conversation.id, latest);
      expect(response.status).toBe(201);
      expect(response.body.assistantMessage).toMatchObject({ versionIndex: version, versionCount: version });
      latest = response.body.assistantMessage.id;
    }
    const sixth = await regenerate(created.conversation.id, latest);
    expect(sixth.status).toBe(409);
    expect(sixth.body.code).toBe("CHAT_VERSION_LIMIT");
    expect(askSpy).toHaveBeenCalledTimes(5);
    expect(await prisma.chatMessage.count({ where: { replyToId: created.userMessage.id } })).toBe(5);
    expect(await prisma.chatMessage.count({ where: { replyToId: created.userMessage.id, isActiveVersion: true } })).toBe(1);
  });

  it("refuses an earlier answer with 409 and no model call", async () => {
    const created = await start();
    const followUp = await append(created.conversation.id, "Then what?");
    const refused = await regenerate(created.conversation.id, created.assistantMessage.id);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("CHAT_REGENERATE_NOT_LATEST");
    const switched = await activate(created.conversation.id, created.assistantMessage.id);
    expect(switched.status).toBe(409);
    expect(switched.body.code).toBe("CHAT_SWITCH_NOT_LATEST");
    expect(askSpy).toHaveBeenCalledTimes(2);
    expect(followUp.assistantMessage.versionCount).toBe(1);
  });

  it("gives one version for a repeated key and replays the same body and status", async () => {
    const created = await start();
    const key = randomUUID();
    const first = await regenerate(created.conversation.id, created.assistantMessage.id, key);
    const replay = await regenerate(created.conversation.id, created.assistantMessage.id, key);
    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(first.body);
    expect(askSpy).toHaveBeenCalledTimes(2);
    expect(await prisma.chatMessage.count({ where: { replyToId: created.userMessage.id } })).toBe(2);

    const status = await request(app).get(`/api/v1/ai/send-requests/${key}`).set(...AUTH).query({ businessProfileId: alice.profile.id });
    expect(status.status).toBe(200);
    expect(status.body).toMatchObject({ status: "COMPLETE", error: null, result: first.body });
    expect(status.body.result.kind).toBe("regenerate");

    // The same key with a different target is a conflict, not a second version.
    const reused = await regenerate(created.conversation.id, first.body.assistantMessage.id, key);
    expect(reused.status).toBe(409);
    expect(reused.body.code).toBe("CHAT_SEND_KEY_CONFLICT");
  });

  it("claims a concurrent double submit before a second model call", async () => {
    const created = await start();
    const key = randomUUID();
    const gate = deferred<{ answer: string; provider: string }>();
    askSpy.mockImplementationOnce(() => gate.promise);
    const run = () => regenerateAnswer(alice.user.id, created.conversation.id, created.assistantMessage.id, alice.profile.id, key);
    const first = run();
    try {
      await vi.waitFor(() => expect(askSpy).toHaveBeenCalledTimes(2));
      await expect(run()).rejects.toMatchObject({ status: 409, code: "CHAT_SEND_IN_PROGRESS" });
      gate.resolve({ answer: "Gated answer.", provider: "gemini" });
      const saved = await first;
      expect(saved.assistantMessage).toMatchObject({ content: "Gated answer.", versionIndex: 2, versionCount: 2 });
      expect(await run()).toEqual(saved);
      expect(askSpy).toHaveBeenCalledTimes(2);
      expect(await prisma.chatMessage.count({ where: { replyToId: created.userMessage.id } })).toBe(2);
    } finally {
      gate.resolve({ answer: "Gated answer.", provider: "gemini" });
      await Promise.allSettled([first]);
    }
  });

  it("spends the same AI rate-limit budget as a send", async () => {
    const created = await start(); // 1 of ASK_BURST's 20
    for (let i = 0; i < 19; i += 1) {
      expect((await regenerate(created.conversation.id, 2147483647)).status).toBe(404);
    }
    const limited = await regenerate(created.conversation.id, created.assistantMessage.id);
    expect(limited.status).toBe(429);
    expect((await request(app).post(`${BASE}/${created.conversation.id}/messages`).set(...AUTH).send({ question: "More?" })).status).toBe(429);
    expect(askSpy).toHaveBeenCalledTimes(1);
    // Switching makes no model call and is outside that budget.
    expect((await activate(created.conversation.id, created.assistantMessage.id)).status).toBe(200);
  });
});

describe("ownership", () => {
  it("404s another owner's or another business's conversation and message for regenerate and switch", async () => {
    const created = await start();
    const target = created.assistantMessage.id;
    const otherBusiness = await makeProfile(alice.user.id, { name: "Alice's Second Store" });
    const mallorys = await (async () => {
      actAs(mallory);
      const response = await request(app).post(BASE).set(...AUTH)
        .send({ businessProfileId: mallory.profile.id, originModule: "Dashboard", question: "Mallory's question?" });
      actAs(alice);
      return response.body;
    })();
    const callsBefore = askSpy.mock.calls.length;

    const attempts: Array<[Owner, number, number, number]> = [
      [mallory, created.conversation.id, target, mallory.profile.id],
      [mallory, created.conversation.id, target, alice.profile.id],
      [alice, created.conversation.id, target, otherBusiness.id],
      [alice, created.conversation.id, mallorys.assistantMessage.id, alice.profile.id],
      [alice, created.conversation.id, created.userMessage.id, alice.profile.id],
      [alice, mallorys.conversation.id, mallorys.assistantMessage.id, alice.profile.id],
    ];
    for (const [actor, conversationId, messageId, businessProfileId] of attempts) {
      actAs(actor);
      const scope = { clientKey: randomUUID(), revision: 1 };
      await request(app).post("/api/v1/ai/selection").set(...AUTH)
        .send({ ...scope, businessProfileId: actor === mallory ? mallory.profile.id : businessProfileId }).expect(204);
      const regenerated = await regenerate(conversationId, messageId, randomUUID(), businessProfileId).query(scope);
      const switched = await activate(conversationId, messageId, businessProfileId).query(scope);
      expect([regenerated.status, switched.status]).toEqual([404, 404]);
      expect(JSON.stringify(regenerated.body) + JSON.stringify(switched.body)).not.toContain("Answer number");
    }
    expect(askSpy.mock.calls.length).toBe(callsBefore);
    expect(await prisma.chatMessage.count()).toBe(4);
  });
});

describe("switching versions", () => {
  it("changes the active version, loads it with versions inline and continues from it", async () => {
    const created = await start("How did sales go?");
    const v2 = (await regenerate(created.conversation.id, created.assistantMessage.id)).body.assistantMessage;
    const v3 = (await regenerate(created.conversation.id, v2.id)).body.assistantMessage;

    const switched = await activate(created.conversation.id, v2.id);
    expect(switched.status).toBe(200);
    expect(switched.body).toEqual({ replyToId: created.userMessage.id, activeMessageId: v2.id, versionIndex: 2, versionCount: 3 });
    const again = await activate(created.conversation.id, v2.id);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(switched.body);

    const loaded = await detail(created.conversation.id);
    expect(loaded.body.messages).toHaveLength(2);
    expect(loaded.body.messages[1]).toMatchObject({ id: v2.id, content: "Answer number 2.", versionIndex: 2, versionCount: 3 });
    expect(loaded.body.messages[1].versions.map((v: { id: number }) => v.id)).toEqual([created.assistantMessage.id, v2.id, v3.id]);

    await append(created.conversation.id, "And next month?");
    expect(askSpy.mock.calls.at(-1)![0].priorTurns).toEqual([{ question: "How did sales go?", answer: "Answer number 2." }]);
  });

  it("keeps feedback per version, including inactive ones", async () => {
    const created = await start();
    const v2 = (await regenerate(created.conversation.id, created.assistantMessage.id)).body.assistantMessage;
    const rated = await request(app).put(`${BASE}/${created.conversation.id}/messages/${created.assistantMessage.id}/feedback`)
      .set(...AUTH).send({ feedback: "up" });
    expect(rated.status).toBe(200);
    expect(rated.body).toMatchObject({ id: created.assistantMessage.id, feedback: "up", versionIndex: 1, versionCount: 2 });
    const loaded = await detail(created.conversation.id);
    expect(loaded.body.messages[1].id).toBe(v2.id);
    expect(loaded.body.messages[1].feedback).toBeNull();
    expect(loaded.body.messages[1].versions[0]).toMatchObject({ id: created.assistantMessage.id, feedback: "up" });
  });
});

describe("conversations stored before versions", () => {
  async function legacyConversation() {
    const conversation = await prisma.conversation.create({ data: {
      userId: alice.user.id, businessProfileId: alice.profile.id, title: "Legacy", originModule: "Dashboard",
    } });
    const at = new Date("2026-10-01T00:00:00.000Z");
    const rows = ["user", "assistant", "user", "assistant", "assistant"].map((role, index) => ({
      conversationId: conversation.id, role, content: `Legacy ${role} ${index}`, createdAt: at,
    }));
    await prisma.chatMessage.createMany({ data: rows });
    const messages = await prisma.chatMessage.findMany({ where: { conversationId: conversation.id }, orderBy: { id: "asc" } });
    return { conversation, messages };
  }

  it("loads unpaired answers as single versions that cannot be regenerated", async () => {
    const { conversation, messages } = await legacyConversation();
    const loaded = await detail(conversation.id);
    expect(loaded.status).toBe(200);
    expect(loaded.body.messages).toHaveLength(5);
    for (const message of loaded.body.messages) {
      expect(message).toMatchObject({ replyToId: null, versionIndex: 1, versionCount: 1 });
      expect(message).not.toHaveProperty("versions");
    }
    const refused = await regenerate(conversation.id, messages[4]!.id);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("CHAT_REGENERATE_NOT_LATEST");
  });

  it("pairs existing answers through the migration backfill and loads them unchanged", async () => {
    const { conversation, messages } = await legacyConversation();
    const migration = readFileSync(join(__dirname, "../../prisma/migrations/20261130154730_chat_message_answer_versions/migration.sql"), "utf8");
    const backfill = /UPDATE "ChatMessage"[\s\S]*?;/.exec(migration)?.[0];
    expect(backfill).toBeDefined();
    await prisma.$executeRawUnsafe(backfill!);

    const paired = await prisma.chatMessage.findMany({ where: { conversationId: conversation.id }, orderBy: { id: "asc" } });
    expect(paired.map((m) => m.replyToId)).toEqual([null, messages[0]!.id, null, messages[2]!.id, null]);
    expect(paired.every((m) => m.isActiveVersion)).toBe(true);

    const loaded = await detail(conversation.id);
    expect(loaded.body.messages.map((m: { id: number; versionCount: number }) => [m.id, m.versionCount]))
      .toEqual(messages.map((m) => [m.id, 1]));
    // The paired latest answer now regenerates like any other.
    expect((await regenerate(conversation.id, messages[3]!.id)).status).toBe(201);
  });
});
