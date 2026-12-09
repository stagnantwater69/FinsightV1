import { UserRole } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/supabase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/supabase")>();
  const { fakeSupabaseAuth } = await import("../helpers/adminSession");
  return { ...actual, supabaseAdmin: { auth: fakeSupabaseAuth } };
});

import request from "supertest";
import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { resetRateLimits } from "../../src/middleware/rateLimit.middleware";
import { sessionToken } from "../helpers/adminSession";
import { disconnectDb, makeOwnerWithProfile, makeUser, resetDb } from "../setup/testDb";

/*
 * THE PRIVACY BOUNDARY, as a contract. Every key any admin endpoint returns
 * must be on this list. Adding a key means deciding, here and in review, that
 * an administrator may see it. Owner bookkeeping must never be on it.
 */
const ALLOWED_KEYS = new Set([
  // accounts
  "users", "nextCursor", "id", "firstName", "lastName", "email", "status", "role", "createdAt",
  "businessProfileCount", "signInMethods", "history",
  // audit rows
  "entries", "actorId", "actor", "action", "targetType", "targetId", "reason", "requestId", "before", "after",
  // overview
  "totalAccounts", "statusCounts", "PENDING_VERIFICATION", "ACTIVE", "SUSPENDED", "DELETION_PENDING", "admins",
  "weeklySignUps", "weekStart", "count", "recentActions",
  // system
  "database", "uptimeSeconds", "checkedAt", "queues",
  // security
  "totpFactors",
]);

function keysOf(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => keysOf(item, into));
  else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      into.add(key);
      keysOf(child, into);
    }
  }
  return into;
}

let token = "";
let ownerId = 0;
let ownerAuthId = "";

beforeAll(async () => {
  await resetDb();
  resetRateLimits();
  const admin = await makeUser();
  await prisma.user.update({ where: { id: admin.id }, data: { role: UserRole.ADMIN } });
  token = sessionToken(admin.authId, { aal: "aal2", totpAgoMs: 10_000 });

  const { user, profile, categories } = await makeOwnerWithProfile({ name: "Aling Nena Secret Store" });
  ownerId = user.id;
  ownerAuthId = user.authId;
  await prisma.user.update({ where: { id: user.id }, data: { middleName: "Hiddenmiddle", phoneNumber: "09171234567", avatarUrl: "https://x/avatar.png" } });
  await prisma.expenseRecord.create({
    data: {
      businessProfileId: profile.id,
      categoryId: categories.Inventory!,
      amount: 98765.43,
      date: new Date(),
      description: "Secret supplier payment",
      vendor: "Secret Vendor",
      source: "MANUAL_ENTRY",
    },
  });
  // An audit row so the history and audit-log responses are not empty.
  await request(app)
    .patch(`/api/v1/admin/users/${user.id}/status`)
    .set("Authorization", `Bearer ${token}`)
    .send({ status: "SUSPENDED", reason: "Contract test suspension" })
    .expect(200);
});

afterAll(disconnectDb);

describe("admin responses expose only allowlisted account fields", () => {
  const paths = () => ["/overview", "/users", `/users/${ownerId}`, "/audit-log", "/admins"];

  it.each([0, 1, 2, 3, 4])("endpoint #%i returns only allowed keys and no owner bookkeeping", async (index) => {
    const path = paths()[index]!;
    const res = await request(app).get(`/api/v1/admin${path}`).set("Authorization", `Bearer ${token}`);
    expect(res.status, path).toBe(200);
    const unexpected = [...keysOf(res.body)].filter((key) => !ALLOWED_KEYS.has(key));
    expect(unexpected, path).toEqual([]);
    const text = JSON.stringify(res.body);
    for (const secret of ["Aling Nena Secret Store", "Secret supplier", "Secret Vendor", "98765", "Hiddenmiddle", "09171234567", "avatar.png", ownerAuthId, "identity_data"]) {
      expect(text, `${path} leaked ${secret}`).not.toContain(secret);
    }
  });

  it("system status carries queue counters only", async () => {
    const res = await request(app).get("/api/v1/admin/system").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.database).toBe("ok");
    for (const value of Object.values(res.body.queues as Record<string, unknown>)) {
      expect(value === null || typeof value === "number").toBe(true);
    }
  });

  it("user detail shows the business-profile count and sign-in method, not the profiles", async () => {
    const res = await request(app).get(`/api/v1/admin/users/${ownerId}`).set("Authorization", `Bearer ${token}`);
    expect(res.body.businessProfileCount).toBe(1);
    expect(res.body.signInMethods).toEqual(["google"]);
    expect(res.body.history[0]).toMatchObject({ action: "user.status_changed", reason: "Contract test suspension" });
  });
});
