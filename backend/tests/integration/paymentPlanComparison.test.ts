import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { ownerAuth } = vi.hoisted(() => ({ ownerAuth: { id: "" } }));
vi.mock("../../src/config/supabase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/supabase")>();
  return {
    ...actual,
    supabaseAdmin: {
      auth: {
        getUser: async (token: string) => token === "owner-token"
          ? { data: { user: { id: ownerAuth.id } }, error: null }
          : { data: { user: null }, error: new Error("Invalid token") },
      },
    },
  };
});

import request from "supertest";
import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { RUNTIME_DETECTION_CONFIG } from "../../src/services/anomalyDetection/config";
import { disconnectDb, makeOwnerWithProfile, resetDb } from "../setup/testDb";

const endpoint = "/api/v1/insights/spending-impact/payment-plans";
const auth = ["Authorization", "Bearer owner-token"] as const;
const today = new Date("2026-10-31T00:00:00.000Z");
const recurringEnabled = RUNTIME_DETECTION_CONFIG.featureFlags.recurring;
let owner: Awaited<ReturnType<typeof makeOwnerWithProfile>>;

beforeEach(async () => {
  await resetDb();
  owner = await makeOwnerWithProfile({ availableFunds: 1_000, timezone: "Asia/Manila" });
  ownerAuth.id = owner.user.authId;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-30T18:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
  RUNTIME_DETECTION_CONFIG.featureFlags.recurring = recurringEnabled;
});
afterAll(disconnectDb);

function compare(overrides: Record<string, unknown> = {}) {
  return request(app).post(endpoint).set(...auth).send({
    businessProfileId: owner.profile.id,
    purchaseAmount: 200,
    ...overrides,
  });
}

describe("payment plan comparison API", () => {
  it("previews only this month's payments and rejects foreign categories without changing the budget", async () => {
    const other = await makeOwnerWithProfile();
    const categoryId = owner.categories.Utilities!;
    const data = { categoryId, businessProfileId: owner.profile.id, month: new Date("2026-10-01T00:00:00Z"), amount: 150 };
    await prisma.categoryBudget.create({ data });
    await compare({ categoryId: other.categories.Utilities! }).expect(404);
    const response = await compare({ categoryId, installmentTerm: 6, laterDate: "2026-11-01" }).expect(200);
    expect(response.body.scenarios).toMatchObject([
      { kind: "cash", budgetPreview: { before: 150, after: -50, dueThisMonth: 200, category: { before: 150, after: -50 } } },
      { kind: "installments", budgetPreview: { before: 150, after: 150, dueThisMonth: 0, dueLater: 200 } },
      { kind: "later", budgetPreview: { before: 150, after: 150, dueThisMonth: 0, dueLater: 200 } },
    ]);
    expect(await prisma.expenseRecord.count({ where: { businessProfileId: owner.profile.id } })).toBe(0);
    const saved = await prisma.categoryBudget.findMany({ where: { businessProfileId: owner.profile.id } });
    expect(saved.map((row) => Number(row.amount))).toEqual([150]);
  });

  it("uses business-local today, confirmed funds, and unpaid active obligations without writing records", async () => {
    RUNTIME_DETECTION_CONFIG.featureFlags.recurring = true;
    const other = await makeOwnerWithProfile();
    const rent = {
      businessProfileId: owner.profile.id,
      categoryId: owner.categories.Utilities!,
      label: "Rent",
      intervalDays: 30,
      expectedAmount: 100,
      nextDueDate: today,
      createdAt: new Date("2026-10-01T00:00:00.000Z"),
    };
    await prisma.recurringSchedule.createMany({ data: [
      rent,
      { ...rent, label: "Internet", expectedAmount: 50, nextDueDate: new Date("2026-10-29T00:00:00.000Z") },
      { ...rent, label: "Phone", expectedAmount: 20 },
      { ...rent, label: "Paused schedule", isActive: false },
      { ...rent, businessProfileId: other.profile.id, categoryId: other.categories.Utilities! },
    ] });
    const expense = { businessProfileId: owner.profile.id, categoryId: owner.categories.Utilities!, date: today, source: "MANUAL_ENTRY" as const };
    await prisma.expenseRecord.createMany({ data: [
      { ...expense, description: "Rent", amount: 100, reviewStatus: "Reviewed" },
      { ...expense, description: "Phone", amount: 20, reviewStatus: "Needs Review" },
    ] });
    await prisma.salesReferenceRecord.create({ data: {
      businessProfileId: owner.profile.id, date: today, description: "Recorded sales", amount: 25,
      source: "MANUAL_ENTRY", reviewStatus: "Reviewed",
    } });

    const response = await compare();

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      asOfDate: "2026-10-31", startingFunds: 925, minimumReserve: 0, monthlyInflow: null,
      // Paying today alone looks 60 days ahead, so November's and December's bills count too.
      projectedThrough: "2026-12-31", scheduledBillCount: 8, recurringBillsIncluded: true,
      scenarios: [{ kind: "cash", fundsAfterDueToday: 725, lowestFunds: 315, months: [
        { month: "2026-10", scheduledBills: 70, closingFunds: 655 },
        { month: "2026-11", scheduledBills: 170, closingFunds: 485 },
        { month: "2026-12", scheduledBills: 170, closingFunds: 315 },
      ] }],
    });
    // Named so the page can say which bill causes a shortfall; another owner's Rent never appears.
    expect(response.body.upcomingBills.slice(0, 2)).toEqual(expect.arrayContaining([
      { date: "2026-10-31", amount: 50, label: "Internet" },
      { date: "2026-10-31", amount: 20, label: "Phone" },
    ]));
    expect(response.body.upcomingBills).toHaveLength(8);
    expect(await prisma.expenseRecord.count({ where: { businessProfileId: owner.profile.id } })).toBe(2);
    const schedule = await prisma.recurringSchedule.findFirstOrThrow({ where: { businessProfileId: owner.profile.id, label: "Rent" } });
    expect(schedule.nextDueDate).toEqual(today);
    expect(schedule.lastRecordedDate).toBeNull();
  });

  it("reports that recurring schedules are excluded when they are disabled", async () => {
    RUNTIME_DETECTION_CONFIG.featureFlags.recurring = false;
    await prisma.recurringSchedule.create({ data: {
      businessProfileId: owner.profile.id, categoryId: owner.categories.Utilities!, label: "Rent",
      intervalDays: 30, expectedAmount: 100, nextDueDate: today,
    } });

    const response = await compare();
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ scheduledBillCount: 0, recurringBillsIncluded: false, scenarios: [{ lowestFunds: 800 }] });
  });

  it("matches payments entered after a same-day declaration and keeps ambiguous schedules outstanding", async () => {
    RUNTIME_DETECTION_CONFIG.featureFlags.recurring = true;
    const scope = { businessProfileId: owner.profile.id, categoryId: owner.categories.Utilities! };
    const schedule = {
      ...scope, nextDueDate: today, intervalDays: 30, createdAt: new Date("2026-10-30T17:00:00.000Z"),
    };
    await prisma.recurringSchedule.createMany({ data: [
      { ...schedule, label: "Rent", expectedAmount: 10 },
      { ...schedule, label: "Internet", expectedAmount: 20 },
      { ...schedule, label: "Utilities", expectedAmount: 30 },
      { ...schedule, label: "Utilities", expectedAmount: 30 },
    ] });
    const expense = { ...scope, date: today, source: "MANUAL_ENTRY" as const, reviewStatus: "Reviewed" };
    await prisma.expenseRecord.createMany({ data: [
      { ...expense, description: "Rent", amount: 10, createdAt: new Date("2026-10-30T17:30:00.000Z") },
      { ...expense, description: "Internet", amount: 20, createdAt: new Date("2026-10-30T16:30:00.000Z") },
      { ...expense, description: "Utilities", amount: 30, createdAt: new Date("2026-10-30T17:30:00.000Z") },
    ] });

    const response = await compare();

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      startingFunds: 940, scheduledBillCount: 11,
      scenarios: [{ lowestFunds: 480, months: [{ scheduledBills: 80 }, { scheduledBills: 90 }, { scheduledBills: 90 }] }],
    });
  });

  it("estimates an installment plan from a term alone, marked as an estimate", async () => {
    const response = await compare({ purchaseAmount: 200, installmentTerm: 6 });

    expect(response.status).toBe(200);
    expect(response.body.scenarios).toMatchObject([
      { kind: "cash", estimated: false },
      { kind: "installments", estimated: true, totalCost: 200, dueToday: 0, additionalCost: 0 },
    ]);
    expect(response.body.scenarios[1].payments).toHaveLength(6);
    expect(response.body.scenarios[1].payments[0]).toEqual({ date: "2026-11-30", amount: 33.33 });
    expect(response.body.scenarios[1].payments[5]).toEqual({ date: "2027-04-30", amount: 33.35 });
  });

  it("accepts a yearly rate and returns its monthly equivalent", async () => {
    const response = await compare({ purchaseAmount: 12000, annualRate: 12, installmentTerm: 6, includeInstallmentOptions: true });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ monthlyRate: 1, scenarios: [{ kind: "installments", totalCost: 12720 }] });
    expect(response.body.installmentOptions).toHaveLength(7);
  });

  it("applies a monthly rate to a term and recommends an approach", async () => {
    // 1,000 recorded cash against a 3,000 price: paying today runs short, 1,000 a month plus 1% does not.
    const response = await compare({ purchaseAmount: 3_000, installmentTerm: 6, monthlyRate: 1, weeklyInflow: 300 });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ monthlyRate: 1, scenarios: [{ kind: "cash" }, { kind: "installments", additionalCost: 180 }] });
    expect(response.body.scenarios[1].payments[0]).toEqual({ date: "2026-11-30", amount: 530 });
    expect(response.body.recommendation).toMatchObject({
      kind: "installments", payToday: { kind: "shortfall", date: "2026-10-31" },
    });
  });

  it("requires authentication and hides foreign and archived profiles", async () => {
    const other = await makeOwnerWithProfile();
    const unauthenticated = await request(app).post(endpoint).send({ businessProfileId: owner.profile.id, purchaseAmount: 5 });
    expect(unauthenticated.status).toBe(401);
    expect((await compare({ businessProfileId: other.profile.id })).status).toBe(404);
    await prisma.businessProfile.update({ where: { id: owner.profile.id }, data: { archivedAt: today } });
    expect((await compare()).status).toBe(404);
  });

  it.each([
    { purchaseAmount: 0 },
    { purchaseAmount: 1.001 },
    { monthlyInflow: -1 },
    { laterDate: "2026-10-31" },
    { laterDate: "2026-11-31" },
    { laterDate: "2031-11-01" },
    { installment: { paymentAmount: 20, downPayment: 3, upfrontFee: 0, paymentCount: 25, firstDueDate: "2026-11-01" } },
    { installment: { paymentAmount: 20, downPayment: 3, upfrontFee: 0, paymentCount: 2, firstDueDate: "2031-10-31" } },
    { installmentTerm: 4 },
    { installmentTerm: 6, monthlyRate: 10.5 },
    { installmentTerm: 6, monthlyRate: 2.955 },
    { installmentTerm: 6, annualRate: 120.01 },
    { installmentTerm: 6, annualRate: -1 },
    { installmentTerm: 6, annualRate: 12.345 },
    { installmentTerm: 6, monthlyRate: 0, annualRate: 12 },
    { installmentTerm: 3, installment: { paymentAmount: 20, downPayment: 0, upfrontFee: 0, paymentCount: 2, firstDueDate: "2026-11-01" } },
  ])("rejects invalid payment-plan inputs %j", async (overrides) => {
    expect((await compare(overrides)).status).toBe(400);
  });
});

describe("inflow suggestion API", () => {
  const suggestionEndpoint = "/api/v1/insights/spending-impact/inflow-suggestion";
  const day = (key: string) => new Date(`${key}T00:00:00.000Z`);

  it("suggests a cautious weekly inflow from 8 weeks of net records, leaving scheduled bills out", async () => {
    const other = await makeOwnerWithProfile();
    // Today is Oct 31; the 8 weeks run Sep 5 to Oct 30, one sale a week.
    const weekStarts = ["2026-09-05", "2026-09-12", "2026-09-19", "2026-09-26", "2026-10-03", "2026-10-10", "2026-10-17", "2026-10-24"];
    const sale = { businessProfileId: owner.profile.id, description: "Sales", source: "MANUAL_ENTRY" as const, reviewStatus: "Reviewed" as const };
    await prisma.salesReferenceRecord.createMany({ data: [
      ...weekStarts.map((start, index) => ({ ...sale, date: day(start), amount: index === 7 ? 5_000 : 1_000 })),
      { ...sale, date: day("2026-10-31"), amount: 9_000 },
      { ...sale, date: day("2026-10-25"), amount: 9_000, reviewStatus: "Needs Review" as const },
      { ...sale, businessProfileId: other.profile.id, date: day("2026-09-06"), amount: 50_000 },
    ] });
    await prisma.recurringSchedule.create({ data: {
      businessProfileId: owner.profile.id, categoryId: owner.categories.Utilities!, label: "Rent",
      intervalDays: 30, expectedAmount: 300, nextDueDate: day("2026-11-05"),
    } });
    const expense = { businessProfileId: owner.profile.id, categoryId: owner.categories.Utilities!, source: "MANUAL_ENTRY" as const, reviewStatus: "Reviewed" as const };
    await prisma.expenseRecord.createMany({ data: [
      { ...expense, date: day("2026-09-06"), description: "Rent", amount: 300 },
      { ...expense, date: day("2026-09-13"), description: "Stock", amount: 200 },
    ] });

    const response = await request(app).get(suggestionEndpoint).set(...auth).query({ businessProfileId: owner.profile.id });

    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    // Weeks net 1,000 (Rent left out), 800, five of 1,000, then 5,000. Counting Rent would make it 800.
    expect(response.body).toEqual({
      from: "2026-09-05", to: "2026-10-30", weeks: 8,
      available: true, weeksWithRecords: 8, averageWeekly: 1_475, suggestedWeekly: 1_000,
    });
  });

  it("reports limited history and hides other owners' businesses", async () => {
    const other = await makeOwnerWithProfile();
    await prisma.salesReferenceRecord.create({ data: {
      businessProfileId: owner.profile.id, date: day("2026-10-20"), description: "Sales", amount: 700,
      source: "MANUAL_ENTRY", reviewStatus: "Reviewed",
    } });

    const limited = await request(app).get(suggestionEndpoint).set(...auth).query({ businessProfileId: owner.profile.id });
    expect(limited.body).toMatchObject({ available: false, reason: "limited_history", weeksWithRecords: 1 });
    const foreign = await request(app).get(suggestionEndpoint).set(...auth).query({ businessProfileId: other.profile.id });
    expect(foreign.status).toBe(404);
    expect((await request(app).get(suggestionEndpoint).query({ businessProfileId: owner.profile.id })).status).toBe(401);
  });

  it("projects with an accepted weekly inflow but refuses a monthly and a weekly one together", async () => {
    const accepted = await compare({ weeklyInflow: 100 });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ weeklyInflow: 100, monthlyInflow: null });
    expect((await compare({ weeklyInflow: 100, monthlyInflow: 100 })).status).toBe(400);
  });
});
