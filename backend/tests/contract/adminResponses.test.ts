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
  // subscriptions on the overview
  "subscriptions", "pendingPayments", "expiringSoon", "ownersAtLimit",
  // payments: the amount paid and the plan price are the only money values here
  "payments", "userId", "channel", "reference", "amountCentavos", "priceCentavos", "periodDays", "paidOn",
  "rejectReason", "reviewerId", "decidedAt", "proofPurgedAt", "hasProof", "user", "reviewer", "ownerPlan", "plan", "endsAt",
  // plan and usage (counts only)
  "lapsedAt", "cycle", "start", "resetsAt", "features", "feature", "used", "limit", "businessProfiles",
  // plans and settings (read-only configuration)
  "provisional", "cycleTimezone", "plus", "limits", "FREE", "PLUS", "RECEIPT_SCAN", "AI_CREDIT", "CSV_IMPORT",
  "BUSINESS_PROFILES", "paymentAccounts", "GOTYME", "MAYA", "proofRetentionDays", "proofLinkMinutes",
  "stepUpMinutes", "reminderDays", "paymentQr", "image", "updatedAt",
  // usage page: totals, shared provider budgets and labelled estimates
  "timezone", "reserved", "estimate", "lowCentavos", "highCentavos", "providerBudgets", "provider", "unitType",
  "cycleStart", "cycleEnd", "usedUnits", "reservedUnits", "limitUnits",
  "daily", "date", "monthlyByModel", "model", "inputTokens", "outputTokens", "thinkingTokens", "calls",
  "estimatedCostCentavos", "low", "high",
  // support: what the owner chose to write, and the admin's replies
  "tickets", "subject", "category", "lastMessageAt", "resolvedAt", "unread", "messages", "fromAdmin", "body", "readAt", "open",
  // security event counts: event names and numbers only
  "since", "counts", "event",
]);

/** Keys that carry money. Only payment amounts and the plan price may reach an administrator. */
const MONEY_KEY = /amount|price|centavo|fund|balance|revenue|expense|sales|income|cost|^(low|high)$/i;
// Plus the Usage page's provider cost estimates, which are not owner money.
const PERMITTED_MONEY_KEYS = new Set([
  "amountCentavos", "priceCentavos", "lowCentavos", "highCentavos", "estimatedCostCentavos", "low", "high",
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
let paymentId = 0;
let ticketId = 0;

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
  const payment = await prisma.paymentSubmission.create({
    data: {
      userId: user.id, priceCentavos: 9900, periodDays: 30, amountCentavos: 9900, channel: "GOTYME",
      reference: "REF123456", referenceNormalized: "REF123456", paidOn: new Date(), proofKey: "users/x/proof.png", proofMime: "image/png",
    },
  });
  paymentId = payment.id;
  const ticket = await prisma.supportTicket.create({
    data: { userId: user.id, subject: "Can't scan", category: "RECEIPT_SCAN", messages: { create: { fromAdmin: false, body: "Help please" } } },
  });
  ticketId = ticket.id;
  await prisma.securityEventRecord.create({ data: { event: "login.failed", userId: ownerId } });
  await prisma.paymentQrCode.create({ data: { channel: "MAYA", mimeType: "image/png", image: new Uint8Array([0x89, 0x50]), updatedById: 1 } });
  await prisma.workerHeartbeat.create({ data: { name: "receipt,csv", startedAt: new Date(), beatAt: new Date() } });
  await prisma.subscriptionUsage.create({ data: { userId: user.id, feature: "RECEIPT_SCAN", cycleStart: new Date(Date.UTC(2026, 0, 1)), used: 3 } });
  await prisma.aiTokenUsage.create({
    data: {
      feature: "CHAT", model: "gemini-3.5-flash", inputTokens: 20, outputTokens: 10,
      thinkingTokens: 5, usedFallbackKey: true,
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
  const paths = () => [
    "/overview", "/users", `/users/${ownerId}`, "/audit-log", "/admins",
    "/payments", `/payments/${paymentId}`, `/users/${ownerId}/plan`, "/plans", "/settings", "/usage", "/usage/ai",
    "/support/summary", "/support/tickets", `/support/tickets/${ticketId}`,
    "/security/events",
  ];

  it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])("endpoint #%i returns only allowed keys and no owner bookkeeping", async (index) => {
    const path = paths()[index]!;
    const res = await request(app).get(`/api/v1/admin${path}`).set("Authorization", `Bearer ${token}`);
    expect(res.status, path).toBe(200);
    // The collection accounts are config, not owner data: checked for their exact shape, then left out of the key scan.
    const { paymentAccounts, ...scanned } = res.body as { paymentAccounts?: unknown };
    if (paymentAccounts !== undefined) {
      expect(paymentAccounts, path).toEqual({
        GOTYME: { name: "Test GoTyme Owner", number: "09000000001" },
        MAYA: { name: "Test Maya Owner", number: "09000000002" },
      });
    }
    const keys = [...keysOf(scanned)];
    const unexpected = keys.filter((key) => !ALLOWED_KEYS.has(key));
    expect(unexpected, path).toEqual([]);
    expect(keys.filter((key) => MONEY_KEY.test(key) && !PERMITTED_MONEY_KEYS.has(key)), path).toEqual([]);
    const text = JSON.stringify(res.body);
    for (const secret of ["Aling Nena Secret Store", "Secret supplier", "Secret Vendor", "98765", "Hiddenmiddle", "09171234567", "avatar.png", ownerAuthId, "identity_data", "users/x/proof.png"]) {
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
    expect(Array.isArray(res.body.queueWarnings)).toBe(true);
    for (const worker of res.body.workers as object[]) {
      expect(Object.keys(worker).sort()).toEqual(["beatAt", "name", "stale", "startedAt"]);
    }
  });

  it("user detail shows the business-profile count and sign-in method, not the profiles", async () => {
    const res = await request(app).get(`/api/v1/admin/users/${ownerId}`).set("Authorization", `Bearer ${token}`);
    expect(res.body.businessProfileCount).toBe(1);
    expect(res.body.signInMethods).toEqual(["google"]);
    expect(res.body.history[0]).toMatchObject({ action: "user.status_changed", reason: "Contract test suspension" });
  });
});
