import { AnomalyFindingFeedback, AnomalyFindingSeverity, AnomalyFindingStatus, AnomalyFindingType } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { authUserId } = vi.hoisted(() => ({ authUserId: { value: "" } }));
vi.mock("../../src/config/supabase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/supabase")>();
  return { ...actual, supabaseAdmin: { auth: { getUser: async (token: string) => token === "valid-token"
    ? { data: { user: { id: authUserId.value } }, error: null }
    : { data: { user: null }, error: new Error("bad token") } } } };
});

import request from "supertest";
import { app } from "../../src/app";
import { env } from "../../src/config/env";
import { prisma } from "../../src/config/prisma";
import { saveFinding } from "../../src/services/anomalyDetection/finding.service";
import { disconnectDb, makeOwnerWithProfile, resetDb } from "../setup/testDb";

let ctx: Awaited<ReturnType<typeof makeOwnerWithProfile>>;
const AUTH = ["Authorization", "Bearer valid-token"] as const;

beforeEach(async () => {
  await resetDb();
  ctx = await makeOwnerWithProfile();
  authUserId.value = ctx.user.authId;
  await saveFinding({
    fingerprint: "http-test", businessProfileId: ctx.profile.id,
    type: AnomalyFindingType.TREND_CHANGE, severity: AnomalyFindingSeverity.MEDIUM,
    score: 0.75, method: "test", title: "Test finding", reasons: ["Test reason"], detectorVersion: "test-v1",
  });
});
afterAll(disconnectDb);

describe("anomaly finding HTTP API", () => {
  it("offers a private expense check only to enrolled owners without changing the record or alert status", async () => {
    const businessProfileId = ctx.profile.id;
    const base = {
      businessProfileId, categoryId: ctx.categories.Inventory!, source: "MANUAL_ENTRY" as const,
      reviewStatus: "Reviewed", description: "Milk", amount: 500,
    };
    await prisma.expenseRecord.createMany({ data: Array.from({ length: 100 }, (_, i) => ({
      ...base, date: new Date(Date.now() - (i + 3) * 86400000), vendor: "Daily Dairy",
    })) });
    const record = await prisma.expenseRecord.create({
      data: { ...base, date: new Date(Date.now() - 86400000), vendor: "Fresh Dairy" },
    });
    const finding = await saveFinding({
      businessProfileId, expenseRecordId: record.id, fingerprint: "private", type: "ML_OUTLIER",
      method: "isolation-forest", status: "SHADOW", title: "Internal", reasons: ["raw score"],
      detectorVersion: "internal", severity: "LOW", score: 0.99,
    });
    const overview = (view = "detail") => request(app).get("/api/v1/insights/expense-overview")
      .set(...AUTH).query({ businessProfileId, view, periodDays: 30 }).expect(200);
    const post = (version: string) => request(app).post("/api/v1/insights/expense-check")
      .set(...AUTH).send({ businessProfileId, id: finding.id, version, answer: "normal" });
    const previous = { ANOMALY_ISOLATION_FOREST_ENABLED: env.ANOMALY_ISOLATION_FOREST_ENABLED,
      EXPENSE_PATTERN_PILOT_PROFILE_IDS: env.EXPENSE_PATTERN_PILOT_PROFILE_IDS };
    try {
      env.ANOMALY_ISOLATION_FOREST_ENABLED = true;
      env.EXPENSE_PATTERN_PILOT_PROFILE_IDS = "";
      const original = (await overview()).body;
      expect(original.expenseCheck).toBeUndefined();
      env.EXPENSE_PATTERN_PILOT_PROFILE_IDS = String(businessProfileId);
      const enabled = (await overview()).body;
      expect(enabled.behavior).toEqual(original.behavior);
      expect(enabled.expenseCheck).toEqual({
        id: finding.id, version: expect.any(String), date: expect.any(String),
        amount: 500, description: "Milk", detail: expect.stringContaining("Fresh Dairy"),
      });
      const { version } = enabled.expenseCheck;
      expect((await overview("dashboard")).body.expenseCheck).toBeUndefined();
      await request(app).patch(`/api/v1/insights/findings/${finding.id}/review`).set(...AUTH)
        .send({ status: "DISMISSED", feedback: "EXPECTED_TRANSACTION" }).expect(404);
      env.ANOMALY_ISOLATION_FOREST_ENABLED = false;
      await post(version).expect(404);
      env.ANOMALY_ISOLATION_FOREST_ENABLED = true;
      authUserId.value = (await makeOwnerWithProfile()).user.authId;
      await post(version).expect(404);
      authUserId.value = ctx.user.authId;
      await post("0".repeat(64)).expect(409);
      await prisma.expenseRecord.update({ where: { id: record.id }, data: { largeExpenseFlag: true } });
      expect((await overview()).body.expenseCheck).toBeUndefined();
      await post(version).expect(409);
      await prisma.expenseRecord.update({ where: { id: record.id }, data: { largeExpenseFlag: false } });
      await prisma.anomalyFinding.updateMany({ where: { fingerprint: "http-test" }, data: { expenseRecordId: record.id } });
      expect((await overview()).body.expenseCheck).toBeUndefined();
      await post(version).expect(409);
      await prisma.anomalyFinding.updateMany({ where: { fingerprint: "http-test" }, data: { expenseRecordId: null } });
      await post(version).expect(204);
      await post(version).expect(409);
      expect((await overview()).body.expenseCheck).toBeUndefined();
      expect(await prisma.expenseRecord.findUnique({ where: { id: record.id } })).toEqual(record);
      expect(await prisma.anomalyFinding.findUnique({ where: { id: finding.id } })).toMatchObject({
        status: "SHADOW", feedback: "EXPECTED_TRANSACTION", reviewedAt: expect.any(Date),
      });
      await prisma.anomalyFinding.update({ where: { id: finding.id }, data: { status: "SUPERSEDED" } });
      const list = await request(app).get("/api/v1/insights/findings").set(...AUTH).query({ businessProfileId });
      expect(list.body.items).toHaveLength(1);
    } finally {
      Object.assign(env, previous);
    }
  });

  it("lists the flagged expense's amount, date and description with its finding", async () => {
    const expense = await prisma.expenseRecord.create({
      data: {
        businessProfileId: ctx.profile.id,
        categoryId: ctx.categories.Inventory!,
        date: new Date("2026-12-07T00:00:00.000Z"),
        description: "Flour 25kg",
        amount: 1850.5,
        source: "MANUAL_ENTRY",
      },
    });
    await saveFinding({
      fingerprint: "http-test-expense", businessProfileId: ctx.profile.id, expenseRecordId: expense.id,
      type: AnomalyFindingType.AMOUNT_OUTLIER, severity: AnomalyFindingSeverity.HIGH,
      score: 0.9, method: "test", title: "Unusual Inventory expense", reasons: ["Test reason"], detectorVersion: "test-v1",
    });

    const list = await request(app).get("/api/v1/insights/findings")
      .set(...AUTH).query({ businessProfileId: ctx.profile.id, status: "OPEN" });
    expect(list.status).toBe(200);
    const byTitle = new Map(list.body.items.map((item: { title: string }) => [item.title, item]));
    expect(byTitle.get("Unusual Inventory expense")).toMatchObject({
      expenseRecordId: expense.id,
      expense: { amount: 1850.5, date: "2026-12-07", description: "Flour 25kg" },
    });
    expect(byTitle.get("Unusual Inventory expense")).not.toHaveProperty("expenseRecord");
    expect(byTitle.get("Test finding")).toMatchObject({ expense: null });
  });

  it("lists and reviews an owned finding", async () => {
    const list = await request(app).get("/api/v1/insights/findings")
      .set(...AUTH).query({ businessProfileId: ctx.profile.id, status: "OPEN" });
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);

    const reviewed = await request(app).patch(`/api/v1/insights/findings/${list.body.items[0].id}/review`)
      .set(...AUTH).send({ status: AnomalyFindingStatus.DISMISSED, feedback: AnomalyFindingFeedback.EXPECTED_TRANSACTION });
    expect(reviewed.status).toBe(200);
    expect(reviewed.body.status).toBe(AnomalyFindingStatus.DISMISSED);
  });

  it("does not expose findings from another business", async () => {
    const other = await makeOwnerWithProfile({ name: "Other" });
    const response = await request(app).get("/api/v1/insights/findings")
      .set(...AUTH).query({ businessProfileId: other.profile.id });
    expect(response.status).toBe(404);
  });
});
