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
import { securityEvent } from "../../src/lib/securityLog";
import { clearVerifiedTokenCache } from "../../src/lib/verifiedTokenCache";
import { resetRateLimits } from "../../src/middleware/rateLimit.middleware";
import { beatWorker, queueWarnings, sweepMonitoring, workerHeartbeats } from "../../src/services/monitoring.service";
import type { ReadinessDetail } from "../../src/services/systemStatus.service";
import { sessionToken } from "../helpers/adminSession";
import { disconnectDb, makeProfile, makeUser, resetDb } from "../setup/testDb";

const DAY = 86_400_000;
let adminToken = "";

const adminGet = (path: string) => request(app).get(`/api/v1/admin${path}`).set("Authorization", `Bearer ${adminToken}`);

beforeEach(async () => {
  await resetDb();
  resetRateLimits();
  clearVerifiedTokenCache();
  const adminUser = await prisma.user.update({ where: { id: (await makeUser()).id }, data: { role: UserRole.ADMIN } });
  adminToken = sessionToken(adminUser.authId, { aal: "aal2", totpAgoMs: 30_000 });
});

afterAll(disconnectDb);

describe("worker heartbeat rows", () => {
  it("upserts one row per lane set and marks it stale after 90 seconds", async () => {
    const started = new Date("2026-12-10T00:00:00Z");
    await beatWorker("receipt", started, new Date("2026-12-10T00:00:30Z"));
    await beatWorker("receipt", started, new Date("2026-12-10T00:01:00Z"));
    expect(await prisma.workerHeartbeat.count()).toBe(1);

    const fresh = await workerHeartbeats(new Date("2026-12-10T00:02:30Z"));
    expect(fresh).toEqual([expect.objectContaining({ name: "receipt", stale: false })]);
    const stale = await workerHeartbeats(new Date("2026-12-10T00:02:31Z"));
    expect(stale[0]!.stale).toBe(true);
  });

  it("shows on the System page", async () => {
    await beatWorker("csv,analysis", new Date());
    const res = await adminGet("/system").expect(200);
    expect(res.body.workers).toEqual([expect.objectContaining({ name: "csv,analysis", stale: false })]);
    expect(res.body.queueWarnings).toEqual([]);
  });
});

describe("queue ageing", () => {
  const quiet = {
    oldestQueuedReceiptScanAgeSeconds: null,
    oldestPendingCsvImportAgeSeconds: null,
    oldestProcessingCsvImportAgeSeconds: null,
    oldestQueuedAnalysisJobAgeSeconds: null,
    oldestQueuedReceiptPurgeAgeSeconds: null,
    oldestQueuedCsvSourcePurgeAgeSeconds: null,
  } as unknown as ReadinessDetail;

  it("warns only past each queue's limit", () => {
    expect(queueWarnings(quiet)).toEqual([]);
    expect(queueWarnings({ ...quiet, oldestQueuedReceiptScanAgeSeconds: 300, oldestProcessingCsvImportAgeSeconds: 1799 })).toEqual([]);
    expect(
      queueWarnings({ ...quiet, oldestQueuedReceiptScanAgeSeconds: 301, oldestQueuedReceiptPurgeAgeSeconds: 3601 }),
    ).toEqual([
      { queue: "receiptScans", label: "Receipt scans", ageSeconds: 301, limitSeconds: 300 },
      { queue: "receiptPurges", label: "Receipt image clean-up", ageSeconds: 3601, limitSeconds: 3600 },
    ]);
  });

  it("flags a receipt scan stuck in processing on the System page", async () => {
    const owner = await makeUser();
    const profile = await makeProfile(owner.id);
    await prisma.receiptScan.create({
      data: {
        businessProfileId: profile.id,
        imageFile: "receipts/stuck.jpg",
        processingStatus: "Processing",
        createdAt: new Date(Date.now() - 10 * 60_000),
      },
    });
    const res = await adminGet("/system").expect(200);
    expect(res.body.queueWarnings).toEqual([expect.objectContaining({ queue: "receiptScans", limitSeconds: 300 })]);
  });
});

describe("security event counts", () => {
  it("records only the allowlisted events, without emails or addresses, and counts the last 7 days", async () => {
    securityEvent("login.failed", { email: "someone@example.com", ip: "203.0.113.9" });
    securityEvent("login.failed", { userId: 5 });
    securityEvent("login.succeeded", { userId: 5 });
    securityEvent("admin.role_changed", { userId: 5 });
    await vi.waitFor(async () => expect(await prisma.securityEventRecord.count()).toBe(3));
    await prisma.securityEventRecord.create({ data: { event: "login.failed", createdAt: new Date(Date.now() - 8 * DAY) } });

    const rows = await prisma.securityEventRecord.findMany();
    expect(JSON.stringify(rows)).not.toMatch(/example\.com|203\.0\.113/);

    const res = await adminGet("/security/events").expect(200);
    expect(res.body.counts).toHaveLength(8);
    expect(res.body.counts).toContainEqual({ event: "login.failed", count: 2 });
    expect(res.body.counts).toContainEqual({ event: "admin.role_changed", count: 1 });
    expect(res.body.counts).toContainEqual({ event: "handoff.failed", count: 0 });
    expect(res.body.counts.map((c: { event: string }) => c.event)).not.toContain("login.succeeded");
  });

  it("is refused to owners", async () => {
    const owner = await makeUser();
    await request(app)
      .get("/api/v1/admin/security/events")
      .set("Authorization", `Bearer ${sessionToken(owner.authId)}`)
      .expect(403);
  });
});

describe("monitoring retention", () => {
  it("deletes heartbeats after 7 days and security events after 90", async () => {
    const now = new Date("2026-12-10T00:00:00Z");
    await prisma.workerHeartbeat.createMany({
      data: [
        { name: "old", startedAt: now, beatAt: new Date(now.getTime() - 8 * DAY) },
        { name: "new", startedAt: now, beatAt: new Date(now.getTime() - 6 * DAY) },
      ],
    });
    await prisma.securityEventRecord.createMany({
      data: [
        { event: "login.failed", createdAt: new Date(now.getTime() - 91 * DAY) },
        { event: "login.failed", createdAt: new Date(now.getTime() - 89 * DAY) },
      ],
    });
    expect(await sweepMonitoring(now)).toEqual({ heartbeats: 1, securityEvents: 1 });
    expect((await prisma.workerHeartbeat.findMany()).map((row) => row.name)).toEqual(["new"]);
    expect(await prisma.securityEventRecord.count()).toBe(1);
  });
});
