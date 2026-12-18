import { Prisma, type BusinessProfile } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPaymentPlans,
  installmentOptions,
  projectPaymentPlans,
  type PaymentPlanTerms,
  type ScheduledBill,
} from "../../src/lib/paymentPlanComparison";

const { comparePaymentPlans } = vi.hoisted(() => ({ comparePaymentPlans: vi.fn() }));
vi.mock("../../src/services/paymentPlanComparison.service", async (original) => ({
  ...(await original<typeof import("../../src/services/paymentPlanComparison.service")>()),
  comparePaymentPlans,
}));
vi.mock("../../src/lib/dates", async (original) => ({
  ...(await original<typeof import("../../src/lib/dates")>()),
  resolveBusinessToday: () => new Date("2026-12-19T00:00:00.000Z"),
}));

import { buildDirectReply } from "../../src/services/chatDirect.service";

const USER_ID = 4;
const TODAY = new Date("2026-12-19T00:00:00.000Z");
const CANONICAL_PROMPT = "Compare 6 and 12 months for ₱12,000.00 at 1% monthly flat interest.";

const profile: BusinessProfile = {
  id: 9,
  userId: USER_ID,
  name: "Kape Shop",
  type: "Cafe",
  availableFunds: new Prisma.Decimal(50000),
  availableFundsBaselineAt: new Date("2026-01-01T00:00:00.000Z"),
  availableFundsBaselineDate: new Date("2026-01-01T00:00:00.000Z"),
  expectedMonthlyExpenses: new Prisma.Decimal(20000),
  expectedMonthlyExpensesSourceMonth: null,
  expenseRecordsCompleteThroughMonth: null,
  expenseRecordsCompleteThroughConfirmedAt: null,
  operatingDays: 26,
  timezone: "Asia/Manila",
  largeExpenseThresholdPercent: new Prisma.Decimal(20),
  logoUrl: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  archivedAt: null,
};

type CompareInput = PaymentPlanTerms & { businessProfileId: number; categoryId?: number };

function mockComparison(startingFunds: number, schedules: readonly ScheduledBill[] | null = []) {
  comparePaymentPlans.mockImplementation(async (_userId: number, input: CompareInput) => {
    const plan = buildPaymentPlans(input, TODAY);
    const projection = projectPaymentPlans(plan, startingFunds, schedules, input.includeInstallmentOptions);
    return {
      ...projection,
      startingFunds,
      recurringBillsIncluded: schedules !== null,
      installmentOptions: installmentOptions(input, TODAY, startingFunds, schedules),
    };
  });
}

function expectAmount(text: string | undefined, amount: number) {
  const [whole, cents] = amount
    .toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    .split(".");
  const pattern = cents === "00"
    ? new RegExp(`(?<![\\d,])${whole}(?:\\.00)?\\b`)
    : new RegExp(`(?<![\\d,])${whole}\\.${cents}\\b`);
  expect(text).toMatch(pattern);
}

const ask = (question: string, priorQuestions: string[] = [], module = "Spending Impact") =>
  buildDirectReply(USER_ID, profile, question, priorQuestions, module);

describe("Spending Impact direct payment-plan comparisons", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockComparison(50000, []);
  });

  it("compares 6 and 12 months at 1% monthly flat interest", async () => {
    const reply = await ask(CANONICAL_PROMPT);
    expect(comparePaymentPlans).toHaveBeenCalledTimes(1);
    expect(comparePaymentPlans).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({
        businessProfileId: profile.id,
        purchaseAmount: 12000,
        monthlyRate: 1,
        includeInstallmentOptions: true,
      }),
    );
    expect((comparePaymentPlans.mock.calls[0]?.[1] as CompareInput | undefined)?.annualRate).toBeUndefined();
    expect(reply).not.toBeNull();
    for (const amount of [2120, 12720, 720, 1120, 13440, 1440]) {
      expectAmount(reply?.answer, amount);
    }
    expect(reply?.answer).not.toMatch(
      /(?:recurring|scheduled)\s+bills?.*(?:not|exclud|without|uncheck|omitt)|(?:not|without|exclud\w*|omitt\w*).*(?:recurring|scheduled)\s+bills?/i,
    );
  });

  it("compares other terms using a yearly flat interest rate", async () => {
    const reply = await ask("Compare 3 and 12 months for ₱12,000.00 at 10% yearly flat interest.");
    expect(comparePaymentPlans).toHaveBeenCalledTimes(1);
    expect(comparePaymentPlans).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({
        businessProfileId: profile.id,
        purchaseAmount: 12000,
        annualRate: 10,
        includeInstallmentOptions: true,
      }),
    );
    expect((comparePaymentPlans.mock.calls[0]?.[1] as CompareInput | undefined)?.monthlyRate).toBeUndefined();
    for (const amount of [4100, 12300, 300, 1100, 13200, 1200]) {
      expectAmount(reply?.answer, amount);
    }
  });

  it("handles 0% flat interest with zero additional cost", async () => {
    const reply = await ask("Compare 6 and 12 months for ₱12,000.00 at 0% monthly flat interest.");
    expect(comparePaymentPlans).toHaveBeenCalledTimes(1);
    const input = comparePaymentPlans.mock.calls[0]?.[1] as CompareInput;
    expect(input).toMatchObject({
      businessProfileId: profile.id,
      purchaseAmount: 12000,
      includeInstallmentOptions: true,
    });
    expect(input.monthlyRate ?? 0).toBe(0);
    expect(input.annualRate ?? 0).toBe(0);
    for (const amount of [2000, 1000, 12000]) {
      expectAmount(reply?.answer, amount);
    }
    expect(reply?.answer).toMatch(/(?<![\d,])0\.00\b|\bno (?:extra )?interest\b|\binterest[- ]free\b|\b0%/i);
  });

  it("reports centavo-rounded final payments when totals do not divide evenly", async () => {
    const reply = await ask("Compare 3 and 6 months for ₱1,000.00 at 3% monthly flat interest.");
    expect(comparePaymentPlans).toHaveBeenCalledTimes(1);
    expect(comparePaymentPlans).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({
        businessProfileId: profile.id,
        purchaseAmount: 1000,
        monthlyRate: 3,
        includeInstallmentOptions: true,
      }),
    );
    for (const amount of [363.33, 363.34, 1090, 90, 196.66, 196.7, 1180, 180]) {
      expectAmount(reply?.answer, amount);
    }
  });

  it("warns about a projected shortfall and flags when recurring bills are excluded", async () => {
    mockComparison(13000, []);
    const shortReply = await ask(CANONICAL_PROMPT);
    expect(shortReply?.answer).toMatch(/shortfall|run(?:s|ning)? short|below zero|negative/i);
    expect(shortReply?.answer).toMatch(/(?<![\d,])440(?:\.00)?\b|2027-12-19|Dec(?:ember)? 19, 2027/i);

    comparePaymentPlans.mockClear();
    mockComparison(50000, null);
    const noBillsReply = await ask(CANONICAL_PROMPT);
    for (const amount of [2120, 1120, 12720, 13440]) {
      expectAmount(noBillsReply?.answer, amount);
    }
    expect(noBillsReply?.answer).toMatch(
      /(?:recurring|scheduled)\s+bills?.*(?:not|exclud|without|uncheck|omitt)|(?:not|without|exclud\w*|omitt\w*).*(?:recurring|scheduled)\s+bills?/i,
    );
  });

  it("supports a follow-up term pair after a prior comparison prompt", async () => {
    const reply = await ask("What about 3 and 9 months?", [CANONICAL_PROMPT]);
    expect(comparePaymentPlans).toHaveBeenCalledTimes(1);
    expect(comparePaymentPlans).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({
        businessProfileId: profile.id,
        purchaseAmount: 12000,
        monthlyRate: 1,
        includeInstallmentOptions: true,
      }),
    );
    for (const amount of [4120, 12360, 360, 1453.33, 1453.36, 13080, 1080]) {
      expectAmount(reply?.answer, amount);
    }
  });

  it.each(["Dashboard", "Expense Insights"])(
    "ignores payment-plan comparison prompts in the %s module",
    async (module) => {
      const reply = await ask(CANONICAL_PROMPT, [], module);
      expect(reply).toBeNull();
      expect(comparePaymentPlans).not.toHaveBeenCalled();
    },
  );

  it.each<[string, string[]]>([
    ["Compare 5 and 12 months for ₱12,000.00 at 1% monthly flat interest.", []],
    ["Compare 6 and 6 months for ₱12,000.00 at 1% monthly flat interest.", []],
    ["Compare 6 and 12 months for ₱0.00 at 1% monthly flat interest.", []],
    ["Compare 6 and 12 months for ₱12,000.123 at 1% monthly flat interest.", []],
    ["Compare 6 and 12 months for ₱12,000.00 at 15% monthly flat interest.", []],
    ["Compare 6 and 12 months for ₱12,000.00 at 150% yearly flat interest.", []],
    ["Compare 6 and 12 months for ₱12,000.00 at -1% monthly flat interest.", []],
    ["Compare 6 and 12 months at 1% monthly flat interest.", []],
    ["What about 3 and 9 months?", []],
    ["What about 4 and 9 months?", [CANONICAL_PROMPT]],
  ])("does not call comparePaymentPlans for malformed input: %s", async (question, priorQuestions) => {
    await ask(question, priorQuestions);
    expect(comparePaymentPlans).not.toHaveBeenCalled();
  });
});
