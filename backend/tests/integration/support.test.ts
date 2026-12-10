import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/supabase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/supabase")>();
  const { fakeSupabaseAuth } = await import("../helpers/adminSession");
  return { ...actual, supabaseAdmin: { auth: fakeSupabaseAuth } };
});

import { UserRole } from "@prisma/client";
import request from "supertest";
import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { resetRateLimits } from "../../src/middleware/rateLimit.middleware";
import { clearVerifiedTokenCache } from "../../src/lib/verifiedTokenCache";
import { sweepResolvedTickets } from "../../src/services/support.service";
import { sessionToken } from "../helpers/adminSession";
import { disconnectDb, makeUser, resetDb } from "../setup/testDb";

const DAY = 86_400_000;
let ownerToken = "";
let otherToken = "";
let adminToken = "";
let adminId = 0;

const owner = (method: "get" | "post", path: string, token = ownerToken) =>
  request(app)[method](`/api/v1/support${path}`).set("Authorization", `Bearer ${token}`);
const admin = (method: "get" | "post" | "patch", path: string) =>
  request(app)[method](`/api/v1/admin/support${path}`).set("Authorization", `Bearer ${adminToken}`);

async function openTicket(body = "The scan button does nothing.") {
  const res = await owner("post", "/tickets").send({ subject: "Scan stuck", category: "RECEIPT_SCAN", body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: number; messages: { id: number }[] };
}

beforeEach(async () => {
  await resetDb();
  resetRateLimits();
  clearVerifiedTokenCache();
  const a = await makeUser();
  const b = await makeUser();
  const adminUser = await prisma.user.update({ where: { id: (await makeUser()).id }, data: { role: UserRole.ADMIN } });
  ownerToken = sessionToken(a.authId);
  otherToken = sessionToken(b.authId);
  adminToken = sessionToken(adminUser.authId, { aal: "aal2", totpAgoMs: 30_000 });
  adminId = adminUser.id;
});

afterAll(disconnectDb);

describe("owner support requests", () => {
  it("creates a ticket with its first message and lists it", async () => {
    const ticket = await openTicket();
    expect(ticket).toMatchObject({ subject: "Scan stuck", category: "RECEIPT_SCAN", status: "OPEN" });
    expect(ticket.messages).toEqual([expect.objectContaining({ fromAdmin: false, body: "The scan button does nothing." })]);
    const list = await owner("get", "/tickets").expect(200);
    expect(list.body.tickets).toEqual([expect.objectContaining({ id: ticket.id, unread: 0 })]);
  });

  it("hides one owner's ticket from another on every route", async () => {
    const ticket = await openTicket();
    expect((await owner("get", `/tickets/${ticket.id}`, otherToken)).status).toBe(404);
    expect((await owner("post", `/tickets/${ticket.id}/messages`, otherToken).send({ body: "mine now" })).status).toBe(404);
    expect((await owner("post", `/tickets/${ticket.id}/read`, otherToken).send({ upTo: 999 })).body).toEqual({ marked: 0 });
    expect((await owner("get", "/tickets", otherToken)).body.tickets).toEqual([]);
    expect(await prisma.supportMessage.count()).toBe(1);
  });

  it("refuses blank, overlong and admin-written messages", async () => {
    expect((await owner("post", "/tickets").send({ subject: "x", category: "OTHER", body: "   " })).status).toBe(400);
    expect((await owner("post", "/tickets").send({ subject: "x", category: "OTHER", body: "a".repeat(4001) })).status).toBe(400);
    const ticket = await openTicket();
    await owner("post", `/tickets/${ticket.id}/messages`).send({ body: "again", fromAdmin: true }).expect(201);
    expect(await prisma.supportMessage.count({ where: { fromAdmin: true } })).toBe(0);
  });

  it("limits new tickets to five an hour", async () => {
    for (let i = 0; i < 5; i++) await openTicket();
    expect((await owner("post", "/tickets").send({ subject: "Sixth", category: "OTHER", body: "hi" })).status).toBe(429);
  });
});

describe("admin inbox", () => {
  it("replies with an audit row that holds no text, and the owner sees one unread until they read it", async () => {
    const ticket = await openTicket();
    expect((await admin("get", "/summary").expect(200)).body).toEqual({ open: 1, unread: 1 });
    const replied = await admin("post", `/tickets/${ticket.id}/messages`).send({ body: "Try updating the app." }).expect(201);
    const replyId = replied.body.messages.at(-1).id as number;
    const audit = await prisma.adminAuditLog.findFirstOrThrow();
    expect(audit).toMatchObject({ actorId: adminId, action: "support.replied", targetId: String(ticket.id), after: { messageId: replyId } });
    expect(JSON.stringify(audit)).not.toContain("Try updating");

    expect((await owner("get", "/summary")).body).toEqual({ unread: 1 });
    // A second reply after the owner looked stays unread.
    await admin("post", `/tickets/${ticket.id}/messages`).send({ body: "Or reinstall." }).expect(201);
    await owner("post", `/tickets/${ticket.id}/read`).send({ upTo: replyId }).expect(200);
    expect((await owner("get", "/summary")).body).toEqual({ unread: 1 });

    await admin("post", `/tickets/${ticket.id}/read`).send({ upTo: ticket.messages[0]!.id }).expect(200);
    expect((await admin("get", "/summary")).body).toEqual({ open: 1, unread: 0 });
  });

  it("resolves and reopens with audit rows, and an owner reply reopens a resolved ticket", async () => {
    const ticket = await openTicket();
    const resolved = await admin("patch", `/tickets/${ticket.id}/status`).send({ status: "RESOLVED" }).expect(200);
    expect(resolved.body).toMatchObject({ status: "RESOLVED", resolvedAt: expect.any(String) });
    await admin("patch", `/tickets/${ticket.id}/status`).send({ status: "RESOLVED" }).expect(200);
    expect(await prisma.adminAuditLog.count({ where: { action: "support.resolved" } })).toBe(1);

    const back = await owner("post", `/tickets/${ticket.id}/messages`).send({ body: "Still broken." }).expect(201);
    expect(back.body).toMatchObject({ status: "OPEN", resolvedAt: null });
    expect((await admin("get", "/tickets?status=OPEN")).body.tickets).toEqual([
      expect.objectContaining({ id: ticket.id, unread: 2, user: expect.objectContaining({ firstName: expect.any(String) }) }),
    ]);
  });

  it("refuses an admin on the owner routes and an owner on the admin routes", async () => {
    expect((await owner("get", "/tickets", adminToken)).body.code).toBe("OWNER_ONLY");
    const res = await request(app).get("/api/v1/admin/support/tickets").set("Authorization", `Bearer ${ownerToken}`);
    expect(res.body.code).toBe("ADMIN_ONLY");
  });
});

describe("retention", () => {
  it("deletes tickets resolved over 180 days ago and keeps open and recent ones", async () => {
    const old = await openTicket();
    const recent = await openTicket();
    const stillOpen = await openTicket();
    const now = new Date();
    await prisma.supportTicket.update({ where: { id: old.id }, data: { status: "RESOLVED", resolvedAt: new Date(now.getTime() - 181 * DAY) } });
    await prisma.supportTicket.update({ where: { id: recent.id }, data: { status: "RESOLVED", resolvedAt: new Date(now.getTime() - 179 * DAY) } });
    await prisma.supportTicket.update({ where: { id: stillOpen.id }, data: { createdAt: new Date(now.getTime() - 400 * DAY) } });
    expect(await sweepResolvedTickets(now)).toEqual({ deleted: 1 });
    expect((await prisma.supportTicket.findMany({ select: { id: true }, orderBy: { id: "asc" } })).map((row) => row.id)).toEqual([recent.id, stillOpen.id]);
    expect(await prisma.supportMessage.count()).toBe(2);
  });
});
