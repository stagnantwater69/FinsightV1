// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiChatProvider, useAiChat } from "./AiChatContext";
import type { ChatMessage, ChatRegenerateResponse, Conversation } from "../lib/types";

/**
 * Regenerate and version state in the provider: a new version replaces the
 * answer in place, an unconfirmed outcome keeps its idempotency key and can be
 * recovered from the send ledger, and a business switch drops a late result.
 */

let profile = { id: 1 };
const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() }));
vi.mock("../lib/api", () => ({ api: mocks }));
vi.mock("./BusinessProfileContext", () => ({ useBusinessProfiles: () => ({ selected: profile }) }));
vi.mock("../components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));
vi.mock("../components/Toast", () => ({ useToast: () => vi.fn() }));
vi.mock("../lib/serverStateCache", () => ({ captureServerStateAccount: () => ({ userId: "versions-owner" }) }));

const conversation: Conversation = { id: 9, title: "Sales check", originModule: "Dashboard", createdAt: "", lastMessageAt: "" };
const question: ChatMessage = { id: 40, role: "user", content: "How did sales go?", createdAt: "", replyToId: null, versionIndex: 1, versionCount: 1 };
const first: ChatMessage = { id: 41, role: "assistant", content: "Answer one", createdAt: "", metadata: null, feedback: "up", replyToId: 40, versionIndex: 1, versionCount: 1 };

function regenerated(id = 42): ChatRegenerateResponse {
  const versions = [
    { id: 41, content: "Answer one", createdAt: "", metadata: null, feedback: "up" as const },
    { id, content: "Answer two", createdAt: "", metadata: null, feedback: null },
  ];
  return {
    kind: "regenerate",
    conversation,
    replyToId: 40,
    assistantMessage: { ...versions[1]!, role: "assistant", replyToId: 40, versionIndex: 2, versionCount: 2, versions },
    provider: "gemini",
    detectedAmount: null,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const wrapper = ({ children }: { children: ReactNode }) => <AiChatProvider>{children}</AiChatProvider>;

async function openThread() {
  const chat = renderHook(() => useAiChat(), { wrapper });
  act(() => chat.result.current.selectConversation(9));
  await waitFor(() => expect(chat.result.current.messages).toHaveLength(2));
  return chat;
}

beforeEach(() => {
  profile = { id: 1 };
  for (const mock of Object.values(mocks)) mock.mockReset();
  sessionStorage.clear();
  mocks.get.mockImplementation(async (url: string) => url === "/ai/conversations"
    ? { data: [conversation] }
    : { data: { ...conversation, messages: [question, first], nextCursor: null } });
});

describe("regenerate", () => {
  it("replaces the answer in place and adds no user message", async () => {
    const chat = await openThread();
    mocks.post.mockResolvedValueOnce({ data: regenerated() });
    act(() => chat.result.current.regenerate(41));
    await waitFor(() => expect(chat.result.current.regeneratingId).toBeNull());
    expect(chat.result.current.messages.map((m) => [m.role, m.id])).toEqual([["user", 40], ["assistant", 42]]);
    expect(chat.result.current.messages[1]?.versions?.map((v) => v.id)).toEqual([41, 42]);
    expect(chat.result.current.freshAnswerId).toBe(42);
  });

  it("reuses its idempotency key after an unconfirmed outcome, and recovers the result from the send ledger", async () => {
    const chat = await openThread();
    mocks.post.mockRejectedValueOnce(new Error("socket hang up"));
    act(() => chat.result.current.regenerate(41));
    await waitFor(() => expect(chat.result.current.answerNotice?.canCheck).toBe(true));
    const key = mocks.post.mock.calls[0]![1].idempotencyKey;

    mocks.get.mockResolvedValueOnce({ data: { status: "COMPLETE", result: regenerated(), error: null, createdAt: "", completedAt: "" } });
    act(() => chat.result.current.checkRegenerate());
    await waitFor(() => expect(chat.result.current.messages[1]?.id).toBe(42));
    expect(mocks.get).toHaveBeenLastCalledWith(`/ai/send-requests/${key}`, { params: { businessProfileId: 1 } });
    expect(chat.result.current.answerNotice).toBeNull();
    expect(chat.result.current.messages).toHaveLength(2);

    // A retry of the same answer after an unknown outcome replays one key rather than writing twice.
    mocks.post.mockRejectedValueOnce(new Error("socket hang up"));
    act(() => chat.result.current.regenerate(42));
    await waitFor(() => expect(chat.result.current.answerNotice?.canCheck).toBe(true));
    mocks.post.mockResolvedValueOnce({ data: regenerated(43) });
    act(() => chat.result.current.regenerate(42));
    await waitFor(() => expect(chat.result.current.messages[1]?.id).toBe(43));
    expect(mocks.post.mock.calls[2]![1].idempotencyKey).toBe(mocks.post.mock.calls[1]![1].idempotencyKey);
    expect(mocks.post.mock.calls[1]![1].idempotencyKey).not.toBe(key);
  });

  it("drops a result that lands after the owner switched business", async () => {
    const chat = await openThread();
    const held = deferred<{ data: ChatRegenerateResponse }>();
    mocks.post.mockReturnValueOnce(held.promise);
    act(() => chat.result.current.regenerate(41));
    expect(chat.result.current.regeneratingId).toBe(41);

    profile = { id: 2 };
    chat.rerender();
    await waitFor(() => expect(chat.result.current.regeneratingId).toBeNull());
    await act(async () => { held.resolve({ data: regenerated() }); await held.promise; });

    expect(chat.result.current.messages).toEqual([]);
    expect(chat.result.current.conversations).toEqual([]);
    expect(chat.result.current.freshAnswerId).toBeNull();
    expect(chat.result.current.answerNotice).toBeNull();
  });
});

describe("send recovery", () => {
  it("does not publish a regenerate result as the answer to a pending send", async () => {
    const chat = await openThread();
    mocks.post.mockRejectedValueOnce(new Error("socket hang up"));
    act(() => chat.result.current.send("Another question"));
    await waitFor(() => expect(chat.result.current.pendingQuestion).toBe("Another question"));

    mocks.get.mockResolvedValueOnce({ data: { status: "COMPLETE", result: regenerated(), error: null, createdAt: "", completedAt: "" } });
    act(() => chat.result.current.checkSendStatus());
    await waitFor(() => expect(chat.result.current.checkingSend).toBe(false));
    expect(chat.result.current.pendingQuestion).toBe("Another question");
    expect(chat.result.current.recoveryMessage).toMatch(/does not match/);
    expect(chat.result.current.messages.map((m) => m.id)).toEqual([40, 41]);
  });
});
