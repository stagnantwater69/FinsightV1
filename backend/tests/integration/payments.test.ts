import { PaymentStatus, UserRole } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({
  uploaded: [] as string[],
  deleted: [] as string[],
  deleteOk: true,
}));

vi.mock("../../src/config/supabase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/supabase")>();
  const { fakeSupabaseAuth } = await import("../helpers/adminSession");
  return { ...actual, supabaseAdmin: { auth: fakeSupabaseAuth } };
});
vi.mock("../../src/services/storage.service", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/services/storage.service")>(),
  uploadPaymentProof: vi.fn(async (userId: number) => {
    const key = `users/${userId}/${storage.uploaded.length}.png`;
    storage.uploaded.push(key);
    return key;
  }),
  deletePaymentProof: vi.fn(async (key: string) => {
    storage.deleted.push(key);
    return storage.deleteOk;
  }),
  signedPaymentProofUrl: vi.fn(async (key: string) => `https://storage.test/${key}?token=short`),
}));

import request from "supertest";
import sharp from "sharp";
import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { env } from "../../src/config/env";
import { MONTHLY_LIMITS, PLUS_PERIOD_DAYS } from "../../src/config/plans";
import { resetRateLimits } from "../../src/middleware/rateLimit.middleware";
import { approvePayment, normalizeReference, setSandboxSubscription, sweepPaymentProofs } from "../../src/services/payment.service";
import { effectivePlan, ownerUsageSummary, reserveUsageNow, usageCycle } from "../../src/services/usage.service";
import { sessionToken } from "../helpers/adminSession";
import { disconnectDb, makeOwnerWithProfile, makeUser, resetDb } from "../setup/testDb";

const DAY = 86_400_000;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const CHECKS = { reference: true, amount: true, recipient: true, date: true };

let owner: Awaited<ReturnType<typeof makeOwnerWithProfile>>;
let ownerToken = "";
let adminId = 0;
let adminToken = "";
let staleAdminToken = "";
const billingMode = env.PLUS_BILLING_MODE;

function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
}

function submit(fields: Partial<Record<"channel" | "reference" | "amount" | "paidOn", string>> = {}, file: Buffer = PNG, token = ownerToken) {
  const req = request(app).post("/api/v1/subscription/payments").set("Authorization", `Bearer ${token}`);
  const values = { channel: "GOTYME", reference: "1012 345-678", amount: "199", paidOn: today(), ...fields };
  for (const [key, value] of Object.entries(values)) req.field(key, value);
  return req.attach("proof", file, { filename: "proof.png", contentType: "image/png" });
}

function admin(method: "get" | "post" | "patch" | "put" | "delete", path: string, token = adminToken) {
  return request(app)[method](`/api/v1/admin${path}`).set("Authorization", `Bearer ${token}`);
}

async function pendingId() {
  const res = await submit();
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as number;
}

beforeEach(async () => {
  env.PLUS_BILLING_MODE = "manual";
  await resetDb();
  resetRateLimits();
  storage.uploaded = [];
  storage.deleted = [];
  storage.deleteOk = true;
  owner = await makeOwnerWithProfile();
  ownerToken = sessionToken(owner.user.authId);
  const adminUser = await makeUser();
  await prisma.user.update({ where: { id: adminUser.id }, data: { role: UserRole.ADMIN } });
  adminId = adminUser.id;
  adminToken = sessionToken(adminUser.authId, { aal: "aal2", totpAgoMs: 10_000 });
  staleAdminToken = sessionToken(adminUser.authId, { aal: "aal2", totpAgoMs: 10 * 60_000 });
});

afterEach(() => { env.PLUS_BILLING_MODE = billingMode; });
afterAll(disconnectDb);

it("returns the same monthly prices and limits to the owner and administrator", async () => {
  const ownerPlan = await request(app).get("/api/v1/subscription").set("Authorization", `Bearer ${ownerToken}`).expect(200);
  const plans = await admin("get", "/plans").expect(200);
  expect(plans.body).toEqual(ownerPlan.body.catalogue);
  expect(plans.body).toEqual({
    provisional: false, cycleTimezone: "Asia/Manila", plus: { priceCentavos: 19900, periodDays: 30 },
    limits: {
      FREE: { BUSINESS_PROFILES: 1, RECEIPT_SCAN: 15, AI_CREDIT: 10, CSV_IMPORT: 2 },
      PLUS: { BUSINESS_PROFILES: 3, RECEIPT_SCAN: 100, AI_CREDIT: 35, CSV_IMPORT: 30 },
    },
  });
});

describe("subscription Sandbox mode", () => {
  const url = "/api/v1/subscription/sandbox";
  const activate = (token = ownerToken) => request(app).put(url).set("Authorization", `Bearer ${token}`);
  const end = () => request(app).delete(url).set("Authorization", `Bearer ${ownerToken}`);

  it("activates and ends Pro for the signed-in owner without any payment", async () => {
    env.PLUS_BILLING_MODE = "sandbox";
    const [before, payment, unauthenticated, admin] = await Promise.all([
      request(app).get("/api/v1/subscription").set("Authorization", `Bearer ${ownerToken}`),
      submit(),
      request(app).put(url),
      activate(adminToken),
    ]);
    expect(before.body).toMatchObject({ plan: "FREE", billingMode: "sandbox", startsAt: null, endsAt: null, paymentAccounts: { GOTYME: null, MAYA: null } });
    expect(payment.status).toBe(403);
    expect(unauthenticated.status).toBe(401);
    expect(admin.status).toBe(403);

    const starts = await Promise.all([activate(), activate()]);
    const period = await prisma.subscription.findUniqueOrThrow({ where: { userId: owner.user.id } });
    for (const response of starts) {
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        plan: "PLUS", isSimulated: true, startsAt: period.startsAt.toISOString(), endsAt: period.endsAt.toISOString(),
      });
      expect(response.body.features).toContainEqual({ feature: "AI_CREDIT", used: 0, limit: MONTHLY_LIMITS.PLUS.AI_CREDIT });
    }
    const remaining = Date.parse(starts[0]!.body.endsAt) - Date.now();
    expect(remaining).toBeGreaterThan(PLUS_PERIOD_DAYS * DAY - 10_000);
    expect(remaining).toBeLessThanOrEqual(PLUS_PERIOD_DAYS * DAY);
    const other = await makeOwnerWithProfile();
    expect((await effectivePlan(prisma, other.user.id)).plan).toBe("FREE");
    expect((await effectivePlan(prisma, owner.user.id, new Date(starts[0]!.body.endsAt))).plan).toBe("FREE");
    const cancelled = await request(app).post("/api/v1/subscription/cancel").set("Authorization", `Bearer ${ownerToken}`)
      .send({ endsAt: period.endsAt.toISOString(), isSimulated: true });
    expect(cancelled.body).toMatchObject({ plan: "FREE", isSimulated: false, startsAt: null, endsAt: null });
    expect(await prisma.paymentSubmission.count()).toBe(0);
    expect(storage.uploaded).toHaveLength(0);
  });

  it("keeps simulations out of manual billing and preserves a paid Pro period", async () => {
    const paymentId = await pendingId();
    env.PLUS_BILLING_MODE = "sandbox";
    await setSandboxSubscription(owner.user.id, true);
    env.PLUS_BILLING_MODE = "manual";
    const [effective, startBlocked, endBlocked] = await Promise.all([effectivePlan(prisma, owner.user.id), activate(), end()]);
    expect(effective.plan).toBe("FREE");
    expect(startBlocked.status).toBe(403);
    expect(endBlocked.status).toBe(403);

    await approvePayment({ actorId: adminId, paymentId, checks: CHECKS });
    const paid = await prisma.subscription.findUniqueOrThrow({ where: { userId: owner.user.id } });
    expect(paid.isSimulated).toBe(false);
    expect(paid.endsAt.getTime() - paid.startsAt.getTime()).toBe(PLUS_PERIOD_DAYS * DAY);
    env.PLUS_BILLING_MODE = "sandbox";
    for (const response of await Promise.all([activate(), end()])) {
      expect(response.body).toMatchObject({
        plan: "PLUS", isSimulated: false, startsAt: paid.startsAt.toISOString(), endsAt: paid.endsAt.toISOString(),
      });
    }
  });
});

describe("owner cancels Pro", () => {
  it("ends an approved Pro period in Sandbox mode and rejects a stale period", async () => {
    const paymentId = await pendingId();
    await approvePayment({ actorId: adminId, paymentId, checks: CHECKS });
    const paid = await prisma.subscription.findUniqueOrThrow({ where: { userId: owner.user.id } });
    env.PLUS_BILLING_MODE = "sandbox";

    const cancel = (endsAt: Date, token = ownerToken) => request(app).post("/api/v1/subscription/cancel")
      .set("Authorization", `Bearer ${token}`).send({ endsAt: endsAt.toISOString(), isSimulated: false });

    expect((await cancel(paid.endsAt, adminToken)).status).toBe(403);
    expect((await cancel(new Date(paid.endsAt.getTime() - DAY))).status).toBe(409);
    expect((await effectivePlan(prisma, owner.user.id)).plan).toBe("PLUS");

    for (const response of await Promise.all([cancel(paid.endsAt), cancel(paid.endsAt)])) {
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ plan: "FREE", endsAt: null, isSimulated: false });
    }
    const cancelled = await prisma.subscription.findUniqueOrThrow({ where: { userId: owner.user.id } });
    expect(cancelled.startsAt).toEqual(paid.startsAt);
    expect(cancelled.endsAt.getTime()).toBeLessThan(paid.endsAt.getTime());
    expect((await prisma.paymentSubmission.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("APPROVED");
    expect(await prisma.adminAuditLog.count({ where: { action: "subscription.cancelled", actorId: owner.user.id } })).toBe(1);
  });
});

describe("owner submits a payment", () => {
  it("stores the normalised reference and price snapshot, and shows it as pending", async () => {
    const id = await pendingId();
    const row = await prisma.paymentSubmission.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ referenceNormalized: "1012345678", priceCentavos: 19900, amountCentavos: 19900, status: "PENDING", proofMime: "image/png" });
    const summary = await request(app).get("/api/v1/subscription").set("Authorization", `Bearer ${ownerToken}`);
    expect(summary.body.payments[0]).toMatchObject({ id, status: "PENDING", reference: "1012 345-678" });
    expect(summary.body.payments[0]).not.toHaveProperty("proofKey");
    expect(summary.body.paymentAccounts).toEqual({
      GOTYME: { name: "Test GoTyme Owner", number: "09000000001" },
      MAYA: { name: "Test Maya Owner", number: "09000000002" },
    });
  });

  it("refuses an account that isn't set up, the old GCash value included, and stores nothing", async () => {
    const saved = env.PAYMENT_MAYA_NUMBER;
    env.PAYMENT_MAYA_NUMBER = "";
    try {
      const res = await submit({ channel: "MAYA" });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/isn't set up/);
    } finally {
      env.PAYMENT_MAYA_NUMBER = saved;
    }
    expect((await submit({ channel: "GCASH" })).status).toBe(400);
    expect(storage.uploaded).toHaveLength(0);
    expect(await prisma.paymentSubmission.count()).toBe(0);
  });

  it("allows one pending payment per owner", async () => {
    await pendingId();
    const res = await submit({ reference: "ANOTHER123" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("PAYMENT_ALREADY_PENDING");
  });

  it("refuses a reference that is pending or approved on the same channel, in any spacing, and accepts it after a rejection", async () => {
    const other = await makeOwnerWithProfile();
    const otherToken = sessionToken(other.user.authId);
    const id = await pendingId();
    const pending = await submit({ reference: "1012345678" }, PNG, otherToken);
    expect(pending.body.code).toBe("PAYMENT_REFERENCE_USED");
    expect(storage.uploaded).toHaveLength(1);

    // A different channel is a different reference space.
    expect((await submit({ reference: "1012345678", channel: "MAYA" }, PNG, otherToken)).status).toBe(201);

    await admin("post", `/payments/${id}/reject`).send({ reason: "Reference not found in GCash" }).expect(200);
    const again = await submit({ reference: "10-12-345-678" });
    expect(again.status).toBe(201);

    // Approved holds the reference too, in the API and in the database.
    await approvePayment({ actorId: adminId, paymentId: again.body.id, checks: CHECKS });
    const third = await makeOwnerWithProfile();
    expect((await submit({ reference: "1012 345 678" }, PNG, sessionToken(third.user.authId))).body.code).toBe("PAYMENT_REFERENCE_USED");
    await expect(prisma.paymentSubmission.create({
      data: {
        userId: third.user.id, priceCentavos: 9900, periodDays: 30, amountCentavos: 9900, channel: "GOTYME",
        reference: "x", referenceNormalized: "1012345678", paidOn: new Date(), proofMime: "image/png",
      },
    })).rejects.toMatchObject({ code: "P2002" });
  });

  it("refuses a payment from an account that is being deleted, and removes its proof", async () => {
    // The request passed sign-in before deletion began; the status is read again under the owner lock.
    const count = vi.spyOn(prisma.paymentSubmission, "count").mockImplementationOnce((async () => {
      await prisma.user.update({ where: { id: owner.user.id }, data: { status: "DELETION_PENDING" } });
      return 0;
    }) as unknown as typeof prisma.paymentSubmission.count);
    const res = await submit();
    count.mockRestore();
    expect(res.status).toBe(403);
    expect(await prisma.paymentSubmission.count()).toBe(0);
    expect(storage.deleted).toEqual(storage.uploaded);
  });

  it("removes the stored proof when the database refuses the payment", async () => {
    const other = await makeOwnerWithProfile();
    await prisma.paymentSubmission.create({
      data: {
        userId: other.user.id, priceCentavos: 9900, periodDays: 30, amountCentavos: 9900, channel: "GOTYME",
        reference: "X", referenceNormalized: "1012345678", paidOn: new Date(), proofMime: "image/png",
      },
    });
    // Pass the early check by racing it: the row appears between the check and the insert.
    const count = vi.spyOn(prisma.paymentSubmission, "count").mockResolvedValue(0);
    const res = await submit();
    count.mockRestore();
    expect(res.body.code).toBe("PAYMENT_REFERENCE_USED");
    expect(storage.deleted).toEqual(storage.uploaded);
  });

  it("refuses a file that is not really an image, and a future date", async () => {
    expect((await submit({}, Buffer.from("not an image at all"))).status).toBe(400);
    const tomorrow = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date(Date.now() + DAY));
    expect((await submit({ paidOn: tomorrow })).status).toBe(400);
    expect((await submit({ paidOn: "2026-02-30" })).status).toBe(400);
    expect(storage.uploaded).toEqual([]);
  });

  it("keeps owners out of the admin payment routes", async () => {
    const id = await pendingId();
    await admin("get", "/payments", ownerToken).expect(403);
    await admin("post", `/payments/${id}/approve`, ownerToken).send({ checks: CHECKS }).expect(403);
  });
});

describe("admin approves", () => {
  it("needs every check ticked (no authenticator code)", async () => {
    const id = await pendingId();
    // A session with no recent code reaches validation instead of being refused.
    await admin("post", `/payments/${id}/approve`, staleAdminToken).send({ checks: { ...CHECKS, recipient: false } }).expect(400);
    expect((await prisma.paymentSubmission.findUniqueOrThrow({ where: { id } })).status).toBe("PENDING");
  });

  it("starts Pro for the period, writes the audit row, and Pro limits apply", async () => {
    const id = await pendingId();
    const before = Date.now();
    const res = await admin("post", `/payments/${id}/approve`).send({ checks: CHECKS });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ status: "APPROVED", ownerPlan: { plan: "PLUS" } });
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { userId: owner.user.id } });
    expect(sub.endsAt.getTime()).toBeGreaterThanOrEqual(before + PLUS_PERIOD_DAYS * DAY);
    expect(sub.endsAt.getTime()).toBeLessThan(Date.now() + PLUS_PERIOD_DAYS * DAY + 1000);
    const audit = await prisma.adminAuditLog.findFirstOrThrow({ where: { action: "payment.approved" } });
    expect(audit).toMatchObject({ actorId: adminId, targetType: "payment", targetId: String(id) });

    for (let index = 0; index < MONTHLY_LIMITS.FREE.RECEIPT_SCAN + 1; index += 1) {
      await reserveUsageNow({ userId: owner.user.id, feature: "RECEIPT_SCAN", action: "test" });
    }
  });

  it("preserves the earlier payment's allowances only until its purchased days end", async () => {
    const id = await pendingId();
    await prisma.paymentSubmission.update({ where: { id }, data: { priceCentavos: 9900, amountCentavos: 9900 } });
    await approvePayment({ actorId: adminId, paymentId: id, checks: CHECKS });
    const previous = await prisma.subscription.findUniqueOrThrow({ where: { userId: owner.user.id } });
    const renewal = await submit({ reference: "9988776655" }).expect(201);
    await approvePayment({ actorId: adminId, paymentId: renewal.body.id, checks: CHECKS });
    const summary = await ownerUsageSummary(owner.user.id);
    expect(summary.features).toEqual(expect.arrayContaining([
      { feature: "AI_CREDIT", limit: 100, used: 0 }, { feature: "RECEIPT_SCAN", limit: 150, used: 0 },
    ]));
    const renewed = await ownerUsageSummary(owner.user.id, previous.endsAt);
    expect(renewed.features).toEqual(expect.arrayContaining([
      { feature: "AI_CREDIT", limit: 35, used: 0 }, { feature: "RECEIPT_SCAN", limit: 100, used: 0 },
    ]));
    expect(renewed.plan).toBe("PLUS");
  });

  it("extends from the current end when the owner renews early", async () => {
    const end = new Date(Date.now() + 10 * DAY);
    await prisma.subscription.create({ data: { userId: owner.user.id, startsAt: new Date(Date.now() - DAY), endsAt: end } });
    const id = await pendingId();
    await approvePayment({ actorId: adminId, paymentId: id, checks: CHECKS });
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { userId: owner.user.id } });
    expect(sub.endsAt.getTime()).toBe(end.getTime() + PLUS_PERIOD_DAYS * DAY);
  });

  it("approves once when two administrators approve at the same moment", async () => {
    const id = await pendingId();
    const results = await Promise.allSettled([
      approvePayment({ actorId: adminId, paymentId: id, checks: CHECKS }),
      approvePayment({ actorId: adminId, paymentId: id, checks: CHECKS }),
      approvePayment({ actorId: adminId, paymentId: id, checks: CHECKS }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const refused = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(refused.map((result) => (result.reason as { code?: string }).code)).toEqual(["PAYMENT_ALREADY_DECIDED", "PAYMENT_ALREADY_DECIDED"]);
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { userId: owner.user.id } });
    expect(sub.endsAt.getTime()).toBeLessThan(Date.now() + (PLUS_PERIOD_DAYS + 1) * DAY);
    expect(await prisma.adminAuditLog.count({ where: { action: "payment.approved" } })).toBe(1);
  });

  it("refuses to approve a rejected payment", async () => {
    const id = await pendingId();
    await admin("post", `/payments/${id}/reject`).send({ reason: "Amount does not match" }).expect(200);
    const res = await admin("post", `/payments/${id}/approve`).send({ checks: CHECKS });
    expect(res.body.code).toBe("PAYMENT_ALREADY_DECIDED");
    expect(await prisma.subscription.count()).toBe(0);
  });
});

describe("rejecting, proofs, adjusting", () => {
  it("needs a reason, which the owner then sees", async () => {
    const id = await pendingId();
    await admin("post", `/payments/${id}/reject`).send({ reason: "no" }).expect(400);
    await admin("post", `/payments/${id}/reject`).send({ reason: "The amount was ₱90, not ₱199" }).expect(200);
    const summary = await request(app).get("/api/v1/subscription").set("Authorization", `Bearer ${ownerToken}`);
    expect(summary.body.payments[0]).toMatchObject({ status: "REJECTED", rejectReason: "The amount was ₱90, not ₱199" });
    expect(await prisma.adminAuditLog.count({ where: { action: "payment.rejected" } })).toBe(1);
  });

  it("gives a short link to the proof and audits every view", async () => {
    const id = await pendingId();
    const first = await admin("post", `/payments/${id}/proof-url`).expect(200);
    expect(first.body.url).toContain("token=short");
    await admin("post", `/payments/${id}/proof-url`).expect(200);
    expect(await prisma.adminAuditLog.count({ where: { action: "payment.proof_viewed", targetId: String(id) } })).toBe(2);
  });

  it("adjusts the end date with a reason, and ending it now returns Free limits", async () => {
    await prisma.subscription.create({ data: { userId: owner.user.id, startsAt: new Date(Date.now() - DAY), endsAt: new Date(Date.now() + 20 * DAY) } });
    const endsAt = new Date(Date.now() + 1000).toISOString();
    const res = await admin("patch", `/users/${owner.user.id}/subscription`, staleAdminToken).send({ endsAt, reason: "Refunded by GCash" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await prisma.adminAuditLog.count({ where: { action: "subscription.adjusted", targetId: String(owner.user.id) } })).toBe(1);
    // No job runs: an end date in the past is Free on the next request.
    expect((await effectivePlan(prisma, owner.user.id, new Date(Date.now() + 2000))).plan).toBe("FREE");
  });
});

describe("proof retention", () => {
  async function decided(daysAgo: number) {
    const id = await pendingId();
    await prisma.paymentSubmission.update({
      where: { id },
      data: { status: PaymentStatus.REJECTED, rejectReason: "test", decidedAt: new Date(Date.now() - daysAgo * DAY) },
    });
    return id;
  }

  it("removes proofs a year after the decision and keeps the record", async () => {
    const old = await decided(400);
    const recent = await decided(30);
    expect(await sweepPaymentProofs()).toEqual({ due: 1, purged: 1 });
    const purged = await prisma.paymentSubmission.findUniqueOrThrow({ where: { id: old } });
    expect(purged).toMatchObject({ proofKey: null, status: "REJECTED" });
    expect(purged.proofPurgedAt).not.toBeNull();
    expect((await prisma.paymentSubmission.findUniqueOrThrow({ where: { id: recent } })).proofKey).not.toBeNull();
    const res = await admin("post", `/payments/${old}/proof-url`);
    expect(res.body.code).toBe("PROOF_PURGED");
  });

  it("keeps the key when storage refuses, so the next sweep tries again", async () => {
    const old = await decided(400);
    storage.deleteOk = false;
    expect(await sweepPaymentProofs()).toEqual({ due: 1, purged: 0 });
    expect((await prisma.paymentSubmission.findUniqueOrThrow({ where: { id: old } })).proofKey).not.toBeNull();
  });

  it("moves a proof that failed to delete behind the others, so it can't block them", async () => {
    const stuck = await decided(500);
    const other = await makeOwnerWithProfile();
    ownerToken = sessionToken(other.user.authId);
    const next = await decided(400);
    // Fixed times, not the clock: the sweep orders by updatedAt, and on a fast runner both rows can share a millisecond.
    const now = Date.now();
    await prisma.paymentSubmission.update({ where: { id: stuck }, data: { updatedAt: new Date(now - 2 * 60_000) } });
    await prisma.paymentSubmission.update({ where: { id: next }, data: { updatedAt: new Date(now - 60_000) } });
    storage.deleteOk = false;
    expect(await sweepPaymentProofs(new Date(now), 1)).toEqual({ due: 1, purged: 0 });
    storage.deleteOk = true;
    expect(await sweepPaymentProofs(new Date(now + 1000), 1)).toEqual({ due: 1, purged: 1 });
    expect((await prisma.paymentSubmission.findUniqueOrThrow({ where: { id: next } })).proofKey).toBeNull();
    expect((await prisma.paymentSubmission.findUniqueOrThrow({ where: { id: stuck } })).proofKey).not.toBeNull();
  });
});

describe("references", () => {
  it("normalises case, spaces and dashes", () => {
    expect(normalizeReference(" ab-12 34 ")).toBe("AB1234");
  });
});

describe("admin usage report", () => {
  it("totals this month across owners, counts owners at their own plan's limit, and shows only shared budgets", async () => {
    const { cycleStart } = usageCycle();
    const plusOwner = await makeOwnerWithProfile();
    await prisma.subscription.create({ data: { userId: plusOwner.user.id, startsAt: new Date(Date.now() - DAY), endsAt: new Date(Date.now() + 20 * DAY) } });
    const lastMonth = new Date(Date.UTC(cycleStart.getUTCFullYear(), cycleStart.getUTCMonth() - 1, 1));
    await prisma.subscriptionUsage.createMany({
      data: [
        { userId: owner.user.id, feature: "RECEIPT_SCAN", cycleStart, used: 14, reserved: 1 },
        { userId: plusOwner.user.id, feature: "RECEIPT_SCAN", cycleStart, used: 15 },
        { userId: plusOwner.user.id, feature: "AI_CREDIT", cycleStart, used: 4 },
        { userId: owner.user.id, feature: "AI_CREDIT", cycleStart: lastMonth, used: 10 },
      ],
    });
    const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    const monthEnd = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1));
    const budget = { provider: "gemini", unitType: "DOCUMENT" as const, cycleStart: monthStart, cycleEnd: monthEnd, limitUnits: 500, usedUnits: 7 };
    await prisma.externalProviderBudget.create({ data: { ...budget, businessProfileId: null, scope: "RESOURCE" } });
    await prisma.externalProviderBudget.create({ data: { ...budget, businessProfileId: owner.profile.id, scope: "BUSINESS", usedUnits: 3 } });

    const res = await admin("get", "/usage").expect(200);
    expect(res.body.features).toEqual([
      { feature: "RECEIPT_SCAN", used: 29, reserved: 1, ownersAtLimit: 1, estimate: { lowCentavos: 29 * 13, highCentavos: 29 * 13 } },
      { feature: "AI_CREDIT", used: 4, reserved: 0, ownersAtLimit: 0, estimate: { lowCentavos: 200, highCentavos: 400 } },
      { feature: "CSV_IMPORT", used: 0, reserved: 0, ownersAtLimit: 0, estimate: null },
    ]);
    expect(res.body.providerBudgets).toEqual([
      expect.objectContaining({ provider: "gemini", usedUnits: 7, reservedUnits: 0, limitUnits: 500 }),
    ]);
  });
});

describe("payment QR codes", () => {
  let QR_PNG: Buffer;
  beforeAll(async () => {
    QR_PNG = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#ffffff" } }).png().toBuffer();
  });
  const putQr = (channel: string, file: Buffer, token = adminToken) =>
    admin("put", `/payment-qr/${channel}`, token).attach("qr", file, { filename: "qr.png", contentType: "image/png" });
  const ownerQr = async () =>
    (await request(app).get("/api/v1/subscription").set("Authorization", `Bearer ${ownerToken}`).expect(200)).body.paymentQr;

  it("lets an admin add, replace and remove a QR, which owners then see beside the account", async () => {
    expect(await ownerQr()).toEqual({ GOTYME: null, MAYA: null });

    const added = await putQr("GOTYME", QR_PNG);
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.GOTYME).toEqual({ image: `data:image/png;base64,${QR_PNG.toString("base64")}`, updatedAt: expect.any(String) });
    expect(await ownerQr()).toEqual({ GOTYME: `data:image/png;base64,${QR_PNG.toString("base64")}`, MAYA: null });

    await putQr("GOTYME", QR_PNG).expect(200);
    await admin("delete", "/payment-qr/GOTYME").expect(200);
    await admin("delete", "/payment-qr/GOTYME").expect(404);
    expect(await ownerQr()).toEqual({ GOTYME: null, MAYA: null });

    const audit = await prisma.adminAuditLog.findMany({ where: { targetType: "payment_qr" }, orderBy: { id: "asc" } });
    expect(audit.map((row) => [row.action, row.actorId, row.targetId])).toEqual([
      ["payment_qr.added", adminId, "GOTYME"],
      ["payment_qr.replaced", adminId, "GOTYME"],
      ["payment_qr.removed", adminId, "GOTYME"],
    ]);
  });

  it("needs a real image and a known channel", async () => {
    await putQr("GOTYME", Buffer.from("<svg onload=alert(1)>"), staleAdminToken).expect(400);
    // A PNG signature with nothing behind it.
    await putQr("GOTYME", PNG).expect(400);
    await putQr("GOTYME", Buffer.concat([QR_PNG, Buffer.alloc(300 * 1024)])).expect(413);
    await putQr("GCASH", QR_PNG).expect(400);
    expect(await prisma.paymentQrCode.count()).toBe(0);
  });

  it("is refused to owners", async () => {
    await putQr("GOTYME", QR_PNG, ownerToken).expect(403);
  });
});
