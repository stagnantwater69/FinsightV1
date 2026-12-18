import { randomUUID } from "node:crypto";
import type { BusinessProfile } from "@prisma/client";
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/lib/apiError";
import {
  checkCurrentSelection, currentChatScope, requireChatScope, sessionClientKey,
} from "../../src/middleware/chatScope.middleware";
import { getConversation } from "../../src/services/conversation.service";
import { routeChat } from "../../src/services/chatRouting.service";

const db = vi.hoisted(() => ({
  profiles: vi.fn(), verify: vi.fn(), conversation: vi.fn(), messages: vi.fn(),
  version: vi.fn(), direct: vi.fn(),
}));
vi.mock("../../src/config/prisma", async (original) => ({
  ...await original<typeof import("../../src/config/prisma")>(),
  prisma: {
    businessProfile: { findMany: db.profiles },
    conversation: { findFirst: db.conversation },
    chatMessage: { findMany: db.messages },
  },
}));
vi.mock("../../src/services/chatSelection.service", async (original) => ({
  ...await original<typeof import("../../src/services/chatSelection.service")>(),
  assertChatBusiness: db.verify,
  chatDataVersion: db.version,
}));
vi.mock("../../src/services/chatDirect.service", () => ({ buildDirectReply: db.direct }));

function req(query: Record<string, unknown>, method = "GET", body?: unknown, token = "synthetic") {
  return { method, query, body, get: () => "Bearer " + token, user: { id: 11 } } as unknown as Request;
}

function scoped<T>(request: Request, handle: () => T | Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    requireChatScope(request, { set: vi.fn() } as unknown as Response, (error?: unknown) => {
      if (error) reject(error);
      else Promise.resolve().then(handle).then(resolve, reject);
    });
  });
}

describe("selected business for Ask FinSight", () => {
  const clientKey = randomUUID();
  const selection = { clientKey, revision: "2" };
  const active = { ...selection, businessProfileId: "23" };

  beforeEach(() => {
    for (const spy of Object.values(db)) spy.mockReset();
    db.profiles.mockResolvedValue([{ id: 23 }]);
    db.verify.mockResolvedValue(undefined);
  });

  it("binds chat to the session and tab without losing it on token refresh", () => {
    const key = (session: string, tab = clientKey) => sessionClientKey(req({}, "GET", undefined,
      "test." + Buffer.from(JSON.stringify({ session_id: session, nonce: randomUUID() })).toString("base64url") + ".mock"), tab);
    expect(key("one")).toBe(key("one"));
    expect(key("one")).not.toBe(key("two"));
    expect(key("one")).not.toBe(key("one", randomUUID()));
  });

  it("does not infer which business to use when there are multiple active profiles", async () => {
    db.profiles.mockResolvedValue([{ id: 23 }, { id: 24 }]);
    await expect(scoped(req({ businessProfileId: 23 }), currentChatScope)).rejects.toMatchObject({ status: 404 });
    expect(db.profiles).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 11, archivedAt: null } }));
  });

  it("never lets a partial selection or an absent profile fall through to the legacy path", async () => {
    const handler = vi.fn();
    for (const query of [{ clientKey, businessProfileId: 23 }, { revision: 2, businessProfileId: 23 }, selection]) {
      await expect(scoped(req(query), handler)).rejects.toThrow();
    }
    expect(db.profiles).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it("preserves independent business scopes across interleaved async requests", async () => {
    const second = { ...selection, clientKey: randomUUID() };
    const read = async () => {
      await Promise.resolve();
      return currentChatScope()?.businessProfileId;
    };
    const result = await Promise.all([
      scoped(req(active, "DELETE"), read),
      scoped(req({ ...second, businessProfileId: 23 }, "POST", { businessProfileId: 24 }), read),
    ]);
    expect(result).toEqual([23, 24]);
    expect(currentChatScope()).toBeUndefined();
    expect(db.verify).toHaveBeenCalledWith(11, sessionClientKey(req({}), second.clientKey), 2, 24);
  });

  it("rechecks the same selection before a delayed response can be saved", async () => {
    db.verify.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ApiError(404, "Business profile not found"));
    await expect(scoped(req(active), checkCurrentSelection)).rejects.toMatchObject({ status: 404 });
    expect(db.verify).toHaveBeenCalledTimes(2);
    expect(db.verify.mock.calls[1]!.slice(0, 4)).toEqual(db.verify.mock.calls[0]);
  });

  it("filters by active business before reading a same-owner thread's messages", async () => {
    db.conversation.mockResolvedValue(null);
    await expect(scoped(req(active), () => getConversation(11, 82))).rejects.toMatchObject({ status: 404 });
    expect(db.conversation).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: 11, id: 82, businessProfileId: 23 }),
    }));
    expect(db.messages).not.toHaveBeenCalled();
  });

  it("requires a verified scope before looking up cached summaries", async () => {
    const profile = { id: 23, timezone: "Asia/Manila" } as BusinessProfile;
    const route = (userId: number, business = profile) =>
      routeChat(userId, business, "Dashboard", "Sales today?", [], null, false, true);
    await expect(scoped(req(active), () => route(12))).rejects.toMatchObject({ status: 404 });
    await expect(scoped(req(active), () => route(11, { ...profile, id: 24 }))).rejects.toMatchObject({ status: 404 });
    expect(db.version).not.toHaveBeenCalled();
    expect(db.direct).not.toHaveBeenCalled();
  });

  it("reuses only matching summaries and refreshes after an edit, switch, or date filter change", async () => {
    const key = randomUUID();
    const summary = (revision: number, businessProfileId = 23, days = 7) =>
      scoped(req({ clientKey: key, revision, businessProfileId }), () =>
        routeChat(11, { id: businessProfileId, timezone: "Asia/Manila" } as BusinessProfile,
          "Dashboard", "Sales?", [], { kind: "rolling", days }, false, true));
    db.version.mockResolvedValue("5");
    db.direct.mockResolvedValueOnce({ intent: "sales", answer: "Before edit" })
      .mockResolvedValueOnce({ intent: "sales", answer: "After edit" })
      .mockResolvedValueOnce({ intent: "sales", answer: "Second business" })
      .mockResolvedValueOnce({ intent: "sales", answer: "First business again" })
      .mockResolvedValueOnce({ intent: "sales", answer: "Month" });
    expect((await summary(1))?.localAnswer).toBe("Before edit");
    expect((await summary(1))?.localAnswer).toBe("Before edit");
    expect(db.direct).toHaveBeenCalledTimes(1);
    expect(db.verify).toHaveBeenCalledTimes(2);
    db.version.mockResolvedValue("6");
    expect((await summary(1))?.localAnswer).toBe("After edit");
    expect((await summary(2, 24))?.localAnswer).toBe("Second business");
    expect((await summary(3))?.localAnswer).toBe("First business again");
    expect((await summary(3, 23, 30))?.localAnswer).toBe("Month");
    expect(db.direct).toHaveBeenCalledTimes(5);
  });

  it("discards figures if the data version changes during calculation", async () => {
    db.version.mockResolvedValueOnce("72").mockResolvedValue("73");
    db.direct.mockResolvedValueOnce({ intent: "sales", answer: "Stale" })
      .mockResolvedValueOnce({ intent: "sales", answer: "Current" });
    const query = { ...active, clientKey: randomUUID() };
    const summary = () => scoped(req(query), () =>
      routeChat(11, { id: 23, timezone: "Asia/Manila" } as BusinessProfile,
        "Dashboard", "Sales?", [], null, false, true));
    expect((await summary())?.intents).toContain("refresh");
    expect((await summary())?.localAnswer).toBe("Current");
    expect(db.direct).toHaveBeenCalledTimes(2);
  });
});
