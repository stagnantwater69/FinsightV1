import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ id: "" }));
vi.mock("../../src/config/supabase", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/config/supabase")>(),
  supabaseAdmin: { auth: { getUser: async () => ({ data: { user: { id: auth.id } }, error: null }) } },
}));

import request from "supertest";
import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { logger } from "../../src/config/logger";
import { checkDailyBudgetAlerts, evaluateBudgetAlerts } from "../../src/services/budgetAlerts.service";
import { createExpenseRecord, updateExpenseRecord } from "../../src/services/expenseRecord.service";
import { businessDayString, disconnectDb, makeOwnerWithProfile, resetDb } from "../setup/testDb";

const path = "/api/v1/insights/budget/alerts";
const header = ["Authorization", "Bearer valid-token"] as const;
const disabled = { thresholds: [], categories: false, forecast: false, bills: false };
const enabled = { ...disabled, thresholds: [75, 90, 100] };
const today = businessDayString("Asia/Manila");
let ctx: Awaited<ReturnType<typeof makeOwnerWithProfile>>;

const alerts = () => prisma.notification.findMany({
  where: { businessProfileId: ctx.profile.id, userId: ctx.user.id, type: "Budget Target" },
  orderBy: { id: "asc" },
});

beforeEach(async () => {
  await resetDb();
  ctx = await makeOwnerWithProfile({}, ["Ingredients"]);
  auth.id = ctx.user.authId;
  await prisma.categoryBudget.create({
    data: {
      businessProfileId: ctx.profile.id, categoryId: ctx.categories.Ingredients!,
      amount: 100, month: new Date(today.slice(0, 7) + "-01T00:00:00Z"),
    },
  });
});
afterAll(disconnectDb);

describe("budget alert delivery", () => {
  it("defaults to off, rejects duplicate thresholds and refuses another owner's profile", async () => {
    const businessProfileId = ctx.profile.id;
    await request(app).get(path).set(...header).query({ businessProfileId }).expect(200, disabled);
    await request(app).put(path).set(...header)
      .send({ businessProfileId, preferences: { ...enabled, thresholds: [75, 75] } }).expect(400);
    const other = await makeOwnerWithProfile();
    auth.id = other.user.authId;
    await request(app).get(path).set(...header).query({ businessProfileId }).expect(404);
    await request(app).put(path).set(...header).send({ businessProfileId, preferences: enabled }).expect(404);
    expect(await prisma.budgetAlertPreference.count()).toBe(0);
  });

  it("uses a single notification for a jump and suppresses lower thresholds on correction", async () => {
    const businessProfileId = ctx.profile.id;
    await request(app).put(path).set(...header).send({ businessProfileId, preferences: enabled }).expect(200, enabled);
    const expense = await createExpenseRecord(ctx.user.id, {
      businessProfileId, categoryId: ctx.categories.Ingredients!, description: "Coffee", amount: 95, date: today,
    });
    const first = await alerts();
    expect(first).toHaveLength(1);
    expect(first[0]?.message).toContain("90%");
    await updateExpenseRecord(ctx.user.id, expense.id, { amount: 80 });
    await updateExpenseRecord(ctx.user.id, expense.id, { amount: 95 });
    expect(await alerts()).toHaveLength(1);
    await updateExpenseRecord(ctx.user.id, expense.id, { amount: 105 });
    expect((await alerts())[1]?.message).toContain("100%");
  });

  it("claims a threshold jump once per scope across competing checks and replays", async () => {
    const businessProfileId = ctx.profile.id;
    const categoryId = ctx.categories.Ingredients!;
    const preferences = { ...enabled, categories: true };
    await request(app).put(path).set(...header).send({ businessProfileId, preferences }).expect(200);
    await prisma.expenseRecord.create({
      data: { businessProfileId, categoryId, description: "Coffee beans", amount: 95,
        date: new Date(today), source: "MANUAL_ENTRY", reviewStatus: "Reviewed" },
    });
    await prisma.budgetAlertPreference.update({ where: { businessProfileId }, data: { lastCheckedDate: null } });
    const warnings = vi.spyOn(logger, "warn");
    try {
      await Promise.all([
        checkDailyBudgetAlerts(), checkDailyBudgetAlerts(),
        evaluateBudgetAlerts(ctx.user.id, businessProfileId), evaluateBudgetAlerts(ctx.user.id, businessProfileId),
      ]);
      const delivered = await alerts();
      expect(delivered).toHaveLength(2);
      await request(app).put(path).set(...header).send({ businessProfileId, preferences }).expect(200);
      await evaluateBudgetAlerts(ctx.user.id, businessProfileId);
      expect(await alerts()).toEqual(delivered);
      expect(warnings).not.toHaveBeenCalledWith({ businessProfileId }, "budget alert evaluation failed");
    } finally {
      warnings.mockRestore();
    }
    const events = await prisma.budgetAlertEvent.findMany({
      where: { businessProfileId, userId: ctx.user.id, month: today.slice(0, 7) },
      select: { scope: true, rule: true },
    });
    expect(events).toHaveLength(4);
    for (const scope of ["total", `category:${categoryId}`]) {
      expect(events).toContainEqual({ scope, rule: "usage:75" });
      expect(events).toContainEqual({ scope, rule: "usage:90" });
    }
    const messages = (await alerts()).map(n => n.message);
    expect(messages).toHaveLength(2);
    expect(messages).toContainEqual(expect.stringMatching(/Your business.*90%/));
    expect(messages).toContainEqual(expect.stringMatching(/Ingredients.*90%/));
  });

  it("does not trigger on reads and allows only one worker to claim the same event", async () => {
    const businessProfileId = ctx.profile.id;
    await request(app).put(path).set(...header).send({ businessProfileId, preferences: enabled }).expect(200);
    await prisma.expenseRecord.create({
      data: {
        businessProfileId, categoryId: ctx.categories.Ingredients!, description: "Milk", amount: 80,
        date: new Date(today), source: "MANUAL_ENTRY", reviewStatus: "Reviewed",
      },
    });
    await request(app).get("/api/v1/insights/budget").set(...header).query({ businessProfileId }).expect(200);
    await request(app).get(path).set(...header).query({ businessProfileId }).expect(200);
    expect(await alerts()).toHaveLength(0);
    await prisma.budgetAlertPreference.update({ where: { businessProfileId }, data: { lastCheckedDate: null } });
    await Promise.all([checkDailyBudgetAlerts(), evaluateBudgetAlerts(ctx.user.id, businessProfileId)]);
    await checkDailyBudgetAlerts();
    expect(await alerts()).toHaveLength(1);
    expect(await prisma.budgetAlertEvent.count({ where: { businessProfileId } })).toBe(1);
  });
});
