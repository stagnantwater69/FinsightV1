import { beforeEach, describe, expect, it, vi } from "vitest";
import { listNotificationsWithUnreadCount } from "../../src/services/notification.service";
import { list, typeCounts } from "../../src/controllers/notification.controller";
import type { Request, Response } from "express";

const { findMany, count, owned } = vi.hoisted(() => ({ findMany: vi.fn(), count: vi.fn(), owned: vi.fn() }));
const queryRaw = vi.hoisted(() => vi.fn());
vi.mock("../../src/config/prisma", () => ({ prisma: { notification: { findMany, count }, $queryRaw: queryRaw } }));
vi.mock("../../src/lib/ownership", () => ({ requireOwnedBusinessProfile: owned }));

const dateCreated = new Date("2026-12-17T00:00:00Z");
const row = (id: number) => ({
  id, businessProfileId: 3, type: "Needs Review", message: "CSV import", dateCreated,
  expenseRecordId: null, importBatchId: 7, readStatus: false,
});

beforeEach(() => {
  vi.clearAllMocks();
  count.mockResolvedValue(501);
  findMany.mockResolvedValue([row(4), row(3), row(2)]);
});

describe("notification archive", () => {
  it("requires an owned business and scopes type totals to the signed-in owner and that profile", async () => {
    const request = (query: Record<string, string>) => ({ query, user: { id: 2 } }) as unknown as Request;
    const json = vi.fn();
    const res = { status: () => ({ json }) } as unknown as Response;
    await expect(typeCounts(request({}), res)).rejects.toThrow();
    owned.mockRejectedValueOnce(new Error("Not found"));
    await expect(typeCounts(request({ businessProfileId: "5" }), res)).rejects.toThrow("Not found");
    expect(queryRaw).not.toHaveBeenCalled();
    const rows = [{ type: "Possible Duplicate", linkedImport: false, csvPrefix: false, total: 8, unread: 4 }];
    queryRaw.mockResolvedValueOnce(rows);
    await typeCounts(request({ businessProfileId: "3" }), res);
    expect(owned).toHaveBeenLastCalledWith(2, 3);
    expect(queryRaw).toHaveBeenCalledExactlyOnceWith(expect.any(Array), 2, 3);
    expect(json).toHaveBeenCalledWith(rows);
  });

  it("filters unread before paging, preserves the full count and uses the id to break ties", async () => {
    const first = await listNotificationsWithUnreadCount(2, 3, { pageSize: 2, unreadOnly: true });
    expect(owned).toHaveBeenCalledWith(2, 3);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: 2, businessProfileId: 3, readStatus: false }, take: 3,
      orderBy: [{ dateCreated: "desc" }, { id: "desc" }],
    }));
    expect(first.unreadCount).toBe(501);
    expect(first.notifications.map((item) => item.id)).toEqual([4, 3]);
    expect(first.notifications[0]).toMatchObject({ importBatchId: 7 });
    expect(first.nextCursor).toBeTruthy();
    findMany.mockResolvedValueOnce([row(2)]);
    const last = await listNotificationsWithUnreadCount(2, 3, { pageSize: 2, unreadOnly: true, cursor: first.nextCursor! });
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: {
        userId: 2, businessProfileId: 3, readStatus: false,
        OR: [{ dateCreated: { lt: dateCreated } }, { dateCreated, id: { lt: 3 } }],
      },
    }));
    expect(last.nextCursor).toBeNull();
  });

  it("scopes cursors to the owner and profile", async () => {
    const first = await listNotificationsWithUnreadCount(2, 3, { pageSize: 1 });
    for (const [user, profile] of [[2, 4], [5, 3]] as const) {
      await expect(listNotificationsWithUnreadCount(user, profile, { cursor: first.nextCursor! }))
        .rejects.toMatchObject({ status: 400 });
    }
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it("sends a raw array and continuation headers, then accepts its All cursor for unread pages", async () => {
    const request = (query: Record<string, string>) => ({ query, user: { id: 2 } }) as unknown as Request;
    const headers = new Map<string, string>();
    const json = vi.fn();
    const res = { setHeader: headers.set.bind(headers), status: () => ({ json }) } as unknown as Response;
    await list(request({ businessProfileId: "3", pageSize: "1" }), res);
    const cursor = headers.get("X-Next-Cursor")!;
    expect(cursor).toBeTruthy();
    expect(headers.get("X-Unread-Count")).toBe("501");
    expect(json).toHaveBeenCalledWith([row(4)]);
    headers.clear();
    findMany.mockResolvedValueOnce([row(2)]);
    await list(request({ businessProfileId: "3", unreadOnly: "true", cursor }), res);
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ readStatus: false, userId: 2, businessProfileId: 3 }),
    }));
    expect(headers.has("X-Next-Cursor")).toBe(false);
    expect(json).toHaveBeenLastCalledWith([row(2)]);
    await expect(list(request({ unreadOnly: "invalid" }), res)).rejects.toThrow();
    await expect(list(request({ pageSize: "0" }), res)).rejects.toThrow();
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
