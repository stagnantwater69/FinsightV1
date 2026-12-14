import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../src/config/prisma";
import { RUNTIME_DETECTION_CONFIG } from "../../src/services/anomalyDetection/config";
import { getBudget, saveBudgets } from "../../src/services/budgetData.service";
import { getBudgetHistory } from "../../src/services/budgetHistory.service";
import { getDashboardSummary } from "../../src/services/dashboard.service";
import { comparePaymentPlans } from "../../src/services/paymentPlanComparison.service";
import { budgetContextLines } from "../../src/services/aiContext.service";
import { prepareRecordsExport } from "../../src/services/recordExport.service";
import { budgetAlertCandidates } from "../../src/lib/budgetAlertRules";
import { makeOwnerWithProfile, resetDb, disconnectDb } from "../setup/testDb";

const recurring = RUNTIME_DETECTION_CONFIG.featureFlags.recurring;
const month = "2026-12";
const today = new Date("2026-12-14T00:00:00Z");
const previous = new Date("2026-11-14T00:00:00Z");
const source = "MANUAL_ENTRY" as const;
type Owner = Awaited<ReturnType<typeof makeOwnerWithProfile>>;

beforeEach(async () => {
  await resetDb();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-13T17:00:00Z"));
  RUNTIME_DETECTION_CONFIG.featureFlags.recurring = true;
});
afterEach(() => {
  vi.useRealTimers();
  RUNTIME_DETECTION_CONFIG.featureFlags.recurring = recurring;
});
afterAll(disconnectDb);

async function business(type: string, limits: Record<string, number>, fixed: string[] = []) {
  const owner = await makeOwnerWithProfile({ type, timezone: "Asia/Manila", availableFunds: 100000 }, Object.keys(limits));
  const entries = Object.entries(limits).map(([name, amount]) => ({ categoryId: owner.categories[name]!, amount }));
  for (const name of Object.keys(limits)) {
    await prisma.expenseCategory.update({
      where: { id: owner.categories[name]! }, data: { costBehavior: fixed.includes(name) ? "FIXED" : "VARIABLE" },
    });
  }
  await saveBudgets(owner.user.id, owner.profile.id, month, entries);
  return owner;
}

function spend(owner: Owner, category: string, amount: number, description = category, date = today) {
  return prisma.expenseRecord.create({ data: {
    businessProfileId: owner.profile.id, categoryId: owner.categories[category]!, date,
    description, amount, source, reviewStatus: "Reviewed",
  } });
}

function read(owner: Owner) {
  return getBudget(owner.user.id, owner.profile.id);
}

describe("business-local Budget Target journeys", () => {
  it("café: agrees with the dashboard, reviewed export, history, Ask FinSight and purchase preview", async () => {
    const owner = await business("Cafe", { Rent: 8000, Utilities: 2000, Ingredients: 40000 }, ["Rent", "Utilities"]);
    const businessProfileId = owner.profile.id;
    await prisma.businessOperatingDay.createMany({ data: Array.from({ length: 7 }, (_, i) => ({
      businessProfileId, weekday: i + 1, isOpen: i < 5,
    })) });
    await prisma.businessOperatingDayOverride.create({ data: {
      businessProfileId, date: new Date("2026-12-25"), type: "CLOSED",
    } });
    await spend(owner, "Ingredients", 28000);
    await prisma.recurringSchedule.createMany({ data: ["Rent", "Utilities"].map(label => ({
      businessProfileId, label, categoryId: owner.categories[label]!, expectedAmount: label === "Rent" ? 8000 : 2000,
      intervalDays: 31, nextDueDate: today, createdAt: previous,
    })) });
    const before = await read(owner);
    expect(before.asOf).toBe("2026-12-14");
    expect(before.availability).toMatchObject({ available: 12000, billsTotal: 10000, daysRemaining: 12, dailyAmount: 1000 });
    await spend(owner, "Rent", 8000);
    const after = await read(owner);
    expect(after.total).toMatchObject({ budget: 50000, spent: 36000, remaining: 14000 });
    expect(after.availability).toMatchObject({ available: 12000, billsTotal: 2000, dailyAmount: 1000 });
    expect(budgetContextLines(after).join("\n")).toContain("Per operating day after today (12 left): PHP 1,000.00");
    const dashboard = await getDashboardSummary(owner.user.id, businessProfileId, { kind: "month", month });
    expect(dashboard.overview.totalExpenses).toBe(after.total.spent);
    const history = await getBudgetHistory(owner.user.id, businessProfileId);
    expect(history.days[13]?.actual).toBe(after.total.spent);
    expect(history.days.at(-1)?.planned).toBe(after.total.budget);
    const csv = await prepareRecordsExport(owner.user.id, { businessProfileId, type: "expense", months: [month] });
    let text = "";
    for await (const chunk of csv.chunks()) text += chunk;
    const amounts = text.trim().split(/\r?\n/).slice(1).map(line => Number(line.split(",")[5]));
    expect(amounts.sort((a, b) => a - b)).toEqual([8000, 28000]);
    const plans = await comparePaymentPlans(owner.user.id, {
      businessProfileId, categoryId: owner.categories.Ingredients!, purchaseAmount: 6000, installmentTerm: 3,
    });
    expect(plans.scenarios[0]?.budgetPreview).toMatchObject({ dailyBefore: 1000, dailyAfter: 500, after: 8000 });
    expect(plans.scenarios[1]?.budgetPreview).toMatchObject({ dailyAfter: 1000, dueThisMonth: 0, dueLater: 6000 });
    expect((await read(owner)).total).toEqual(after.total);
  });

  it("laundry: a partial payment leaves the same balance due in Budget Target and Spending Impact", async () => {
    const owner = await business("Laundry", { Water: 2000, Detergent: 6000 }, ["Water"]);
    const businessProfileId = owner.profile.id;
    const schedule = await prisma.recurringSchedule.create({ data: {
      businessProfileId, label: "Water", categoryId: owner.categories.Water!, expectedAmount: 2000,
      intervalDays: 31, nextDueDate: today, createdAt: previous,
    } });
    await spend(owner, "Water", 750);
    for (const advanced of [false, true]) {
      if (advanced) await prisma.recurringSchedule.update({ where: { id: schedule.id },
        data: { lastRecordedDate: today, nextDueDate: new Date("2027-01-14") } });
      const budget = await read(owner);
      expect(budget.availability).toMatchObject({ billsTotal: 1250, available: 6000 });
      const projection = await comparePaymentPlans(owner.user.id, { businessProfileId, purchaseAmount: 500 });
      expect(projection.scenarios[0]?.months[0]?.scheduledBills).toBe(1250);
      expect(projection.scenarios[0]?.months[1]?.scheduledBills).toBe(2000);
    }
  });

  it("retail: overspending, unbudgeted items and a second business stay isolated", async () => {
    const a = await business("Retail", { Inventory: 10000, Packaging: 1000 });
    const other = await prisma.expenseCategory.create({ data: { businessProfileId: a.profile.id, name: "Other" } });
    a.categories.Other = other.id;
    const b = await business("Retail", { Inventory: 50000 });
    await spend(a, "Inventory", 4000);
    await spend(a, "Packaging", 3000);
    await spend(a, "Other", 1000);
    await spend(b, "Inventory", 50000);
    const result = await read(a);
    expect(result.categories.find(line => line.categoryId === other.id)?.status).toBe("no_budget");
    expect(result.availability).toMatchObject({ available: 3000, dailyAmount: 176.47 });
    expect(result.total.spent).toBe(8000);
    expect((await read(b)).availability?.available).toBe(0);
    await expect(getBudget(a.user.id, b.profile.id)).rejects.toMatchObject({ status: 404 });
    await expect(comparePaymentPlans(a.user.id, { businessProfileId: a.profile.id, categoryId: b.categories.Inventory!, purchaseAmount: 1 }))
      .rejects.toMatchObject({ status: 404 });
    const alerts = budgetAlertCandidates(result, { thresholds: [75, 90, 100], forecast: false, bills: false, categories: true });
    expect(alerts.filter(event => event.message)).toMatchObject([{ scope: "category:" + a.categories.Packaging, rule: "usage:100" }]);
  });

  it("distinguishes two payments on the business-local day a schedule started", async () => {
    const owner = await business("Cafe", { Rent: 1000, Phone: 500 }, ["Rent", "Phone"]);
    const businessProfileId = owner.profile.id;
    for (const [label, amount, timestamp] of [
      ["Rent", 1000, "2026-12-13T16:10:00Z"],
      ["Phone", 500, "2026-12-13T16:50:00Z"],
    ] as const) {
      const categoryId = owner.categories[label]!;
      await prisma.recurringSchedule.create({ data: {
        businessProfileId, categoryId, label, expectedAmount: amount, intervalDays: 31, nextDueDate: today,
        createdAt: new Date("2026-12-13T16:30:00Z"),
      } });
      await prisma.expenseRecord.create({ data: {
        businessProfileId, categoryId, date: today, source, reviewStatus: "Reviewed",
        amount, description: label, createdAt: new Date(timestamp),
      } });
    }
    const budget = await read(owner);
    expect(budget.availability?.bills).toMatchObject([{ label: "Rent", amount: 1000, needsReview: false }]);
    const preview = await comparePaymentPlans(owner.user.id, { businessProfileId, purchaseAmount: 500 });
    expect(preview.scenarios[0]?.months[0]?.scheduledBills).toBe(1000);
  });

  it("restaurant: flags a budget at risk when sales slow before expenses overtake sales", async () => {
    const owner = await business("Restaurant", { Ingredients: 30000 });
    await spend(owner, "Ingredients", 30000, "Prior stock", previous);
    await spend(owner, "Ingredients", 4000);
    for (const [date, amount] of [[previous, 60000], [today, 7000]] as const) {
      await prisma.salesReferenceRecord.create({ data: {
        businessProfileId: owner.profile.id, amount, date, description: "Sales", source, reviewStatus: "Reviewed",
      } });
    }
    const result = await read(owner);
    expect(result.total.budget).toBe(30000);
    expect(result.advice).toContainEqual(expect.objectContaining({ kind: "above_sales", amount: 14500 }));
    expect(result.advice.some(tip => tip.kind === "on_track")).toBe(false);
  });
});
