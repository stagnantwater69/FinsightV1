import { AccountStatus, UserRole } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/supabase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/supabase")>();
  const { fakeSupabaseAuth } = await import("../helpers/adminSession");
  return { ...actual, supabaseAdmin: { auth: fakeSupabaseAuth } };
});

import request from "supertest";
import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { resetRateLimits } from "../../src/middleware/rateLimit.middleware";
import { clearVerifiedTokenCache } from "../../src/lib/verifiedTokenCache";
import { transition } from "../../src/services/accountLifecycle.service";
import { setUserRole, writeAudit } from "../../src/services/admin.service";
import { deleteAccount } from "../../src/services/auth.service";
import { sessionToken, supabaseCalls } from "../helpers/adminSession";
import { disconnectDb, makeProfile, makeUser, resetDb } from "../setup/testDb";

const ADMIN_GETS = ["/overview", "/users", "/users/1", "/audit-log", "/system", "/admins"];
// One path under every owner-data router in app.ts.
const OWNER_GETS = [
  "/business-profiles",
  "/ai/conversations",
  "/records/categories",
  "/records/expenses",
  "/records/sales",
  "/records/receipts",
  "/records/receipt-batches",
  "/records/csv-imports",
  "/records",
  "/dashboard",
  "/notifications",
  "/insights",
  "/subscription",
  "/support/tickets",
];

async function makeAdmin(email?: string) {
  const user = await makeUser(email ? { email } : {});
  return prisma.user.update({ where: { id: user.id }, data: { role: UserRole.ADMIN } });
}

const fresh = (authId: string) => sessionToken(authId, { aal: "aal2", totpAgoMs: 30_000 });

function suspend(token: string, userId: number, reason = "Reported for abuse") {
  return request(app)
    .patch(`/api/v1/admin/users/${userId}/status`)
    .set("Authorization", `Bearer ${token}`)
    .send({ status: "SUSPENDED", reason });
}

beforeEach(async () => {
  await resetDb();
  resetRateLimits();
  clearVerifiedTokenCache();
  supabaseCalls.length = 0;
});

afterAll(disconnectDb);

describe("admin access gate", () => {
  it("refuses an owner on every admin route, whatever their MFA level", async () => {
    const owner = await makeUser();
    const token = sessionToken(owner.authId, { aal: "aal2", totpAgoMs: 1_000 });
    for (const path of ADMIN_GETS) {
      const res = await request(app).get(`/api/v1/admin${path}`).set("Authorization", `Bearer ${token}`);
      expect(res.status, path).toBe(403);
      expect(res.body.code, path).toBe("ADMIN_ONLY");
    }
    const patch = await suspend(token, owner.id);
    expect(patch.status).toBe(403);
    expect(patch.body.code).toBe("ADMIN_ONLY");
  });

  it("refuses an unauthenticated caller with 401", async () => {
    expect((await request(app).get("/api/v1/admin/overview")).status).toBe(401);
  });

  it("asks an admin without a second factor for MFA on every route", async () => {
    const admin = await makeAdmin();
    const token = sessionToken(admin.authId, { aal: "aal1" });
    for (const path of ADMIN_GETS) {
      const res = await request(app).get(`/api/v1/admin${path}`).set("Authorization", `Bearer ${token}`);
      expect(res.status, path).toBe(403);
      expect(res.body.code, path).toBe("MFA_REQUIRED");
    }
    expect((await suspend(token, 1)).body.code).toBe("MFA_REQUIRED");
  });

  it("lets an aal2 admin read, but asks for a fresh code before a status change", async () => {
    const admin = await makeAdmin();
    const owner = await makeUser();
    const stale = sessionToken(admin.authId, { aal: "aal2", totpAgoMs: 6 * 60_000 });
    expect((await request(app).get("/api/v1/admin/overview").set("Authorization", `Bearer ${stale}`)).status).toBe(200);
    const res = await suspend(stale, owner.id);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("STEP_UP_REQUIRED");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).status).toBe(AccountStatus.ACTIVE);
  });

  it("keeps a suspended admin out even with aal2", async () => {
    const admin = await makeAdmin();
    await prisma.user.update({ where: { id: admin.id }, data: { status: AccountStatus.SUSPENDED } });
    const res = await request(app).get("/api/v1/admin/overview").set("Authorization", `Bearer ${fresh(admin.authId)}`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("ACCOUNT_NOT_ACTIVE");
  });
});

describe("administrator accounts are not owners", () => {
  it("refuses an admin on every owner router, before anything else runs", async () => {
    const admin = await makeAdmin();
    const token = fresh(admin.authId);
    for (const path of OWNER_GETS) {
      const res = await request(app).get(`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
      expect(res.status, path).toBe(403);
      expect(res.body.code, path).toBe("OWNER_ONLY");
    }
    const created = await request(app).post("/api/v1/business-profiles").set("Authorization", `Bearer ${token}`).send({ name: "Admin shop" });
    expect(created.body.code).toBe("OWNER_ONLY");
    expect(await prisma.businessProfile.count()).toBe(0);
    const payment = await request(app).post("/api/v1/subscription/payments").set("Authorization", `Bearer ${token}`).field("channel", "GOTYME");
    expect(payment.body.code).toBe("OWNER_ONLY");
    expect((await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${token}`)).status).toBe(200);
  });

  it("still lets an owner through", async () => {
    const owner = await makeUser();
    const res = await request(app).get("/api/v1/business-profiles").set("Authorization", `Bearer ${sessionToken(owner.authId)}`);
    expect(res.status).toBe(200);
  });

  it("refuses to make an owner with businesses an administrator", async () => {
    const owner = await makeUser({ email: "shop@example.com" });
    await makeProfile(owner.id);
    await expect(setUserRole("shop@example.com", UserRole.ADMIN, "test")).rejects.toThrow(/has businesses/);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).role).toBe(UserRole.OWNER);
    expect(await prisma.adminAuditLog.count()).toBe(0);
  });
});

describe("suspending and reactivating", () => {
  it("suspends an owner, bans the identity, writes one audit row, and the API then refuses the owner", async () => {
    const admin = await makeAdmin();
    const owner = await makeUser();
    const ownerToken = sessionToken(owner.authId);
    expect((await request(app).get("/api/v1/notifications").set("Authorization", `Bearer ${ownerToken}`)).status).toBe(200);

    const res = await suspend(fresh(admin.authId), owner.id).set("x-request-id", "req-suspend-1");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("SUSPENDED");
    expect(supabaseCalls).toContainEqual({ method: "updateUserById", args: [owner.authId, { ban_duration: "876000h" }] });

    const audit = await prisma.adminAuditLog.findMany();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorId: admin.id,
      action: "user.status_changed",
      targetType: "user",
      targetId: String(owner.id),
      reason: "Reported for abuse",
      requestId: "req-suspend-1",
      before: { status: "ACTIVE" },
      after: { status: "SUSPENDED" },
    });

    const refused = await request(app).get("/api/v1/notifications").set("Authorization", `Bearer ${ownerToken}`);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("ACCOUNT_NOT_ACTIVE");

    const back = await request(app)
      .patch(`/api/v1/admin/users/${owner.id}/status`)
      .set("Authorization", `Bearer ${fresh(admin.authId)}`)
      .send({ status: "ACTIVE", reason: "Appeal accepted" });
    expect(back.status).toBe(200);
    expect(supabaseCalls.at(-1)).toEqual({ method: "updateUserById", args: [owner.authId, { ban_duration: "none" }] });
    expect(await prisma.adminAuditLog.count()).toBe(2);
  });

  it("requires a reason, and refuses no-op and self changes without writing audit rows", async () => {
    const admin = await makeAdmin();
    const owner = await makeUser();
    const token = fresh(admin.authId);
    expect((await suspend(token, owner.id, "  ")).status).toBe(400);
    expect((await suspend(token, admin.id)).status).toBe(409);
    const reactivate = await request(app)
      .patch(`/api/v1/admin/users/${owner.id}/status`)
      .set("Authorization", `Bearer ${token}`)
      .send({ status: "ACTIVE", reason: "Not suspended" });
    expect(reactivate.status).toBe(409);
    expect(await prisma.adminAuditLog.count()).toBe(0);
    expect(supabaseCalls).toEqual([]);
  });

  it("rolls the audit row back with the status change when the transaction fails", async () => {
    const owner = await makeUser();
    await expect(
      transition(owner, AccountStatus.SUSPENDED, {
        reason: "test",
        inTransaction: async (tx) => {
          await writeAudit(tx, { actorId: 1, action: "user.status_changed", targetType: "user", targetId: String(owner.id), reason: "x" });
          throw new Error("boom");
        },
      }),
    ).rejects.toThrow("boom");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).status).toBe(AccountStatus.ACTIVE);
    expect(await prisma.adminAuditLog.count()).toBe(0);
  });
});

describe("the last active administrator", () => {
  it("survives two admins suspending each other at once, and the loser is not left banned", async () => {
    const a = await makeAdmin();
    const b = await makeAdmin();
    const results = await Promise.all([suspend(fresh(a.authId), b.id), suspend(fresh(b.authId), a.id)]);
    expect(results.filter((res) => res.status === 200)).toHaveLength(1);

    const active = await prisma.user.findMany({ where: { role: UserRole.ADMIN, status: AccountStatus.ACTIVE } });
    expect(active).toHaveLength(1);
    const lastBan = supabaseCalls.filter((call) => call.args[0] === active[0]!.authId).at(-1);
    if (lastBan) expect(lastBan.args[1]).toEqual({ ban_duration: "none" });
    expect(await prisma.adminAuditLog.count()).toBe(1);
  });

  it("suspends and demotes the same admin at once without a deadlock or a stray ban", async () => {
    const actor = await makeAdmin();
    const target = await makeAdmin("target@example.com");
    await makeAdmin();
    const [suspension, demotion] = await Promise.allSettled([
      suspend(fresh(actor.authId), target.id),
      setUserRole("target@example.com", UserRole.OWNER, "test"),
    ]);
    expect(suspension.status === "fulfilled" && suspension.value.status).toBe(200);
    expect(demotion.status).toBe("fulfilled");
    const row = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
    expect(row).toMatchObject({ status: AccountStatus.SUSPENDED, role: UserRole.OWNER });
    expect(await prisma.adminAuditLog.count()).toBe(2);
  });

  it("cannot be demoted, while a second admin can", async () => {
    const only = await makeAdmin("only@example.com");
    await expect(setUserRole("only@example.com", UserRole.OWNER, "test")).rejects.toThrow(/only active administrator/);
    await makeAdmin();
    await expect(setUserRole("ONLY@example.com", UserRole.OWNER, "test")).resolves.toEqual({ userId: only.id, changed: true });
    const row = await prisma.adminAuditLog.findFirstOrThrow();
    expect(row).toMatchObject({ actorId: null, action: "user.role_changed", before: { role: "ADMIN" }, after: { role: "OWNER" } });
  });

  it("cannot delete their own account through the owner flow", async () => {
    const admin = await makeAdmin();
    await expect(deleteAccount(admin.id, "any password")).rejects.toThrow(/server console/);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).status).toBe(AccountStatus.ACTIVE);
    expect(supabaseCalls).toEqual([]);
  });
});

describe("the audit ledger", () => {
  it("refuses UPDATE and DELETE at the database", async () => {
    await prisma.$transaction((tx) =>
      writeAudit(tx, { actorId: null, action: "user.role_changed", targetType: "user", targetId: "1", reason: "seed" }),
    );
    await expect(prisma.adminAuditLog.updateMany({ data: { reason: "edited" } })).rejects.toThrow(/cannot be changed/);
    await expect(prisma.adminAuditLog.deleteMany()).rejects.toThrow(/cannot be changed/);
    expect(await prisma.adminAuditLog.count()).toBe(1);
  });
});

describe("reads", () => {
  it("searches, filters and pages users with a cursor", async () => {
    const admin = await makeAdmin();
    for (let i = 0; i < 30; i += 1) await makeUser({ email: `owner${i}@shop.ph` });
    const token = fresh(admin.authId);
    const first = await request(app).get("/api/v1/admin/users?q=shop.ph").set("Authorization", `Bearer ${token}`);
    expect(first.body.users).toHaveLength(25);
    const second = await request(app)
      .get(`/api/v1/admin/users?q=shop.ph&cursor=${first.body.nextCursor}`)
      .set("Authorization", `Bearer ${token}`);
    expect(second.body.users).toHaveLength(5);
    expect(second.body.nextCursor).toBeNull();
    const ids = [...first.body.users, ...second.body.users].map((user: { id: number }) => user.id);
    expect(new Set(ids).size).toBe(30);

    const suspended = await request(app).get("/api/v1/admin/users?status=SUSPENDED").set("Authorization", `Bearer ${token}`);
    expect(suspended.body.users).toEqual([]);
  });
});
