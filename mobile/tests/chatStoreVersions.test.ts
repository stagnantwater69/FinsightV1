import { describe, expect, it, vi } from "vitest";
import { createChatStore, type ChatTransport } from "../src/lib/chatStore";
import type { ChatSendPersistence, PendingChatSend } from "../src/lib/chatSendIntent";
import type { ChatMessage, ChatMessageVersion, ChatRegenerateResponse, ChatSendResponse, Conversation, ConversationDetail } from "../src/lib/types";

/**
 * Answer versions: "Try another answer" replaces the latest answer in place,
 * the switcher moves between stored answers, and Stop only stops waiting.
 * State logic only; the sheet's rendering is covered in render/askFinSightVersions.
 */

const conversation = (id: number): Conversation => ({ id, title: `Thread ${id}`, originModule: "Dashboard", createdAt: "2026-11-01T00:00:00Z", lastMessageAt: "2026-11-01T00:00:00Z" });
const at = (minute: number) => `2026-11-01T00:${String(minute).padStart(2, "0")}:00Z`;
const version = (id: number, content: string, minute: number, feedback: "up" | "down" | null = null): ChatMessageVersion => ({
  id, content, createdAt: at(minute), metadata: { references: [], pages: [], actions: [], followUps: [`Follow-up for ${content}`], period: null, amountCheck: "passed" }, feedback,
});
const question: ChatMessage = { id: 40, role: "user", content: "How did sales go?", createdAt: at(0), replyToId: null, versionIndex: 1, versionCount: 1 };
const single: ChatMessage = { ...version(41, "Answer one", 1), role: "assistant", replyToId: 40, versionIndex: 1, versionCount: 1 };
const versions = [version(41, "Answer one", 1, "up"), version(45, "Answer two", 2), version(46, "Answer three", 3)];
const threeOfThree: ChatMessage = { ...versions[2]!, role: "assistant", replyToId: 40, versionIndex: 3, versionCount: 3, versions };

const detail = (id: number, answer: ChatMessage): ConversationDetail => ({ ...conversation(id), messages: [question, answer], nextCursor: null });
const regenerated = (id = 47, count = 2): ChatRegenerateResponse => {
  const all = count === 2 ? [version(41, "Answer one", 1), version(id, "A fresh answer", 4)] : [...versions, version(id, "A fresh answer", 4)];
  return { kind: "regenerate", conversation: conversation(7), replyToId: 40, assistantMessage: { ...all.at(-1)!, role: "assistant", replyToId: 40, versionIndex: all.length, versionCount: all.length, versions: all }, provider: "gemini", detectedAmount: null };
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function transport(answer: ChatMessage = single, over: Partial<ChatTransport> = {}) {
  return {
    listConversations: vi.fn(async () => [conversation(7)]),
    getConversation: vi.fn(async (id: number) => detail(id, answer)),
    createConversation: vi.fn(async () => { throw new Error("not used"); }),
    sendMessage: vi.fn(async (): Promise<ChatSendResponse> => { throw new Error("not used"); }),
    regenerate: vi.fn(async () => regenerated()),
    setActiveVersion: vi.fn(async (_c: number, messageId: number) => ({ replyToId: 40, activeMessageId: messageId, versionIndex: 1, versionCount: 3 })),
    renameConversation: vi.fn(async () => undefined), deleteConversation: vi.fn(async () => undefined), rateMessage: vi.fn(async () => undefined),
    ...over,
  } satisfies ChatTransport;
}
async function opened(api: ChatTransport, persistence?: ChatSendPersistence) {
  const store = createChatStore(api, persistence);
  store.setBusinessProfile(1, "owner-a");
  await store.selectConversation(7);
  return store;
}
const shown = (store: Awaited<ReturnType<typeof opened>>) => store.getState().messages.at(-1)!;

describe("try another answer", () => {
  it("replaces the latest answer in place: no new question, same thread length", async () => {
    const api = transport();
    const store = await opened(api);
    await store.regenerate(41);
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(api.regenerate).toHaveBeenCalledExactlyOnceWith(7, 41, { businessProfileId: 1, idempotencyKey: expect.stringMatching(/^[A-Za-z0-9_-]{8,100}$/) });
    const messages = store.getState().messages;
    expect(messages).toHaveLength(2);
    expect(messages.filter((m) => m.role === "user")).toEqual([question]);
    expect(shown(store)).toMatchObject({ id: 47, content: "A fresh answer", versionIndex: 2, versionCount: 2 });
    expect(store.getState().lastArrivedId).toBe(47);
    expect(store.getState().regenerating).toBeNull();
    expect(store.getState().pendingSend).toBeNull();
  });

  it("marks the answer as regenerating while it runs and ignores a second tap", async () => {
    const gate = deferred<ChatRegenerateResponse>();
    const api = transport(single, { regenerate: vi.fn(() => gate.promise) });
    const store = await opened(api);
    const first = store.regenerate(41);
    await vi.waitFor(() => expect(api.regenerate).toHaveBeenCalledTimes(1));
    expect(store.getState().regenerating).toBe(41);
    expect(store.getState().sending).toBe(false);
    await store.regenerate(41);
    await store.send("A different question");
    expect(api.regenerate).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).not.toHaveBeenCalled();
    gate.resolve(regenerated());
    await first;
    expect(store.getState().messages).toHaveLength(2);
  });

  it("offers nothing on an earlier answer or at the version cap", async () => {
    const atCap = { ...threeOfThree, versionCount: 5 };
    const api = transport(atCap);
    const store = await opened(api);
    await store.regenerate(40);
    await store.regenerate(46);
    expect(api.regenerate).not.toHaveBeenCalled();
    expect(store.getState().error).toBe("Up to 5 answers per question.");
  });

  it("shows the server's version-limit refusal inline and keeps the old answer", async () => {
    const api = transport(single, { regenerate: vi.fn(async () => { throw Object.assign(new Error("Up to 5 answers per question."), { status: 409, code: "CHAT_VERSION_LIMIT" }); }) });
    const store = await opened(api);
    await store.regenerate(41);
    expect(store.getState().error).toBe("Up to 5 answers per question.");
    expect(shown(store)).toMatchObject({ id: 41, content: "Answer one" });
    expect(store.getState().pendingSend).toBeNull();
  });

  it("drops a late result after the business changes", async () => {
    const gate = deferred<ChatRegenerateResponse>();
    const api = transport(single, { regenerate: vi.fn(() => gate.promise) });
    const store = await opened(api);
    const pending = store.regenerate(41);
    await vi.waitFor(() => expect(api.regenerate).toHaveBeenCalledTimes(1));
    store.setBusinessProfile(2, "owner-a");
    gate.resolve(regenerated());
    await pending;
    expect(store.getState().messages).toEqual([]);
    expect(store.getState().conversations).toEqual([]);
    expect(store.getState().regenerating).toBeNull();
    expect(store.getState().lastArrivedId).toBeNull();
  });

  it("recovers a regenerate after the app was killed mid-request", async () => {
    let saved: PendingChatSend | null = null;
    const persistence: ChatSendPersistence = {
      read: vi.fn(async () => saved),
      store: vi.fn(async (intent) => { saved = intent; }),
      remove: vi.fn(async () => { saved = null; }),
    };
    const lost = deferred<ChatRegenerateResponse>();
    const first = await opened(transport(single, { regenerate: vi.fn(() => lost.promise) }), persistence);
    void first.regenerate(41);
    await vi.waitFor(() => expect(saved?.regenerate).toEqual({ messageId: 41 }));
    const key = saved!.body.idempotencyKey;

    // A fresh store, as after relaunch; the server finished while the app was gone.
    const api = transport(single, { getSendStatus: vi.fn(async () => ({ status: "COMPLETE" as const, result: regenerated(), error: null, createdAt: at(4), completedAt: at(4) })) });
    const store = createChatStore(api, persistence);
    store.setBusinessProfile(1, "owner-a");
    await vi.waitFor(() => expect(store.getState().pendingSend?.regenerate).toEqual({ messageId: 41 }));
    await store.selectConversation(7);
    await store.checkSend();
    expect(api.getSendStatus).toHaveBeenCalledWith(key, 1);
    expect(store.getState().messages.map((m) => m.id)).toEqual([40, 47]);
    expect(store.getState().pendingSend).toBeNull();
    expect(saved).toBeNull();
  });
});

describe("version switcher", () => {
  it("shows the chosen version at once with its own text, metadata and rating, then saves it", async () => {
    const api = transport(threeOfThree);
    const store = await opened(api);
    await store.switchVersion(41);
    expect(shown(store)).toMatchObject({ id: 41, content: "Answer one", versionIndex: 1, versionCount: 3, feedback: "up" });
    expect(shown(store).metadata?.followUps).toEqual(["Follow-up for Answer one"]);
    expect(api.setActiveVersion).toHaveBeenCalledExactlyOnceWith(7, 41, 1);
    expect(store.getState().messages).toHaveLength(2);
  });

  it("rates the version on screen, and the rating stays with it after switching away and back", async () => {
    const api = transport(threeOfThree);
    const store = await opened(api);
    await store.switchVersion(45);
    await store.rate(45, "down");
    expect(api.rateMessage).toHaveBeenCalledExactlyOnceWith(7, 45, "down", 1);
    await store.switchVersion(46);
    expect(shown(store).feedback).toBeNull();
    await store.switchVersion(45);
    expect(shown(store)).toMatchObject({ id: 45, feedback: "down" });
  });

  it("reverts to the saved version and says so when saving fails", async () => {
    const api = transport(threeOfThree, { setActiveVersion: vi.fn(async () => { throw new Error("Network unavailable"); }) });
    const store = await opened(api);
    await store.switchVersion(45);
    expect(shown(store)).toMatchObject({ id: 46, content: "Answer three", versionIndex: 3 });
    expect(store.getState().error).toMatch(/^Couldn't switch answers\./);
  });

  it("saves only the last of several quick taps", async () => {
    const api = transport(threeOfThree);
    const store = await opened(api);
    await Promise.all([store.switchVersion(45), store.switchVersion(41), store.switchVersion(45)]);
    expect(vi.mocked(api.setActiveVersion).mock.calls.map((call) => call[1])).toEqual([45]);
    expect(shown(store).id).toBe(45);
  });
});

describe("stop and drafts", () => {
  it("stops waiting without putting the late answer into the open thread", async () => {
    const gate = deferred<ChatRegenerateResponse>();
    const api = transport(single, { regenerate: vi.fn(() => gate.promise) });
    const store = await opened(api);
    const pending = store.regenerate(41);
    await vi.waitFor(() => expect(api.regenerate).toHaveBeenCalledTimes(1));
    store.stop();
    expect(store.getState()).toMatchObject({ regenerating: null, pendingSend: null, stopped: true });
    gate.resolve(regenerated());
    await pending;
    expect(shown(store)).toMatchObject({ id: 41, content: "Answer one" });
    // The server kept it; a reload shows it.
    vi.mocked(api.getConversation).mockResolvedValueOnce(detail(7, regenerated().assistantMessage));
    await store.reloadConversation();
    expect(shown(store).id).toBe(47);
  });

  it("keeps an unsent draft per conversation", async () => {
    const api = transport();
    const store = await opened(api);
    store.setInput("Draft for seven");
    store.newChat();
    expect(store.getState().input).toBe("");
    await store.selectConversation(7);
    expect(store.getState().input).toBe("Draft for seven");
  });
});
