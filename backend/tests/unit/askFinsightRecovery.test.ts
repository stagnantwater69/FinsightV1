import type { BusinessProfile } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { groundAnswer } from "../../src/services/aiAnswer.service";
import { buildModuleContext } from "../../src/services/aiContext.service";
import { buildRecoveryReply, matchesRecoveryQuestion } from "../../src/services/chatRecovery.service";

const read = vi.hoisted(() => vi.fn());
vi.mock("../../src/config/prisma", () => ({ prisma: {} }));
vi.mock("../../src/services/recoveryTarget.service", () => ({ getRecoveryTarget: read }));
vi.mock("../../src/lib/dates", async (original) => ({
  ...(await original<typeof import("../../src/lib/dates")>()),
  resolveBusinessToday: () => new Date("2026-12-05T00:00:00Z"),
}));

const profile = { id: 9, timezone: "Asia/Manila" } as BusinessProfile;
const question = "Explain my recovery target for this month. Which costs affect it, and what records should I check?";
const data = {
  month: "2026-12", asOf: "2026-12-05", basis: { expenseRecords: 4, salesRecords: 2 },
  status: "below_target", target: 50000, remaining: 17500, sales: 32500, progress: 65,
  estimatedProfit: -10500, marginBasis: "this_month", marginPercent: 60, marginWarning: null,
  costs: { variable: 13000, fixed: 30000, recordedFixed: 28000, expectedBills: 2000 },
  excluded: { amount: 60000, count: 1 }, pending: { amount: 0, count: 0 }, reviewReasons: [],
  history: [{ month: "2026-11", status: "needs_review", sales: 90000, target: 20000 }],
};

describe("Ask FinSight monthly recovery", () => {
  beforeEach(() => { read.mockReset().mockResolvedValue(data); });

  it("uses only current business recovery facts, independent of the dashboard period and lookup planner", async () => {
    const planLookups = vi.fn();
    const built = await buildModuleContext(4, profile, "Dashboard", question, undefined, {
      pagePeriod: { kind: "month", month: "2025-06" }, planLookups,
    });
    expect(read).toHaveBeenCalledWith(4, 9, 3);
    expect(planLookups).not.toHaveBeenCalled();
    expect(built.basis).toEqual({ ...data.basis, from: "2026-12-01", to: data.asOf });
    expect(built.context).not.toMatch(/budget|operating day|daily|2025-06/i);
    const reply = await groundAnswer(async () => ({ provider: "gemini", answer: "costs,excluded" }), { ...built, question });
    for (const figure of ["50,000", "17,500", "13,000", "30,000", "60,000"]) expect(reply.answer).toContain(figure);
    expect(reply.metadata.actions).toContainEqual(expect.objectContaining({ kind: "open-records", dateFrom: "2026-12-01" }));
  });

  it.each(["needs_review", "no_positive_margin", "insufficient_data", "no_fixed_costs"])(
    "a model cannot claim success, prescribe cuts or invent figures for %s", async (status) => {
      read.mockResolvedValue({ ...data, status, target: null, remaining: null, marginPercent: -5,
        reviewReasons: ["Review the purchase date."] });
      const built = await buildModuleContext(4, profile, "Dashboard", "Did I break even?");
      const reply = await groundAnswer(async () => ({ provider: "openrouter", answer: "You exceeded your target! Cut PHP 999.99." }), { ...built, question });
      expect(reply.answer).toContain("Review the purchase date.");
      expect(reply.answer).not.toMatch(/exceeded|reached|cut|999|17,500/i);
    },
  );

  it("labels last month's margin as provisional and never reuses it as a current verdict", async () => {
    read.mockResolvedValue({ ...data, status: "needs_review", marginBasis: "previous_month", marginBasisMonth: "2026-11", sales: 0 });
    const built = await buildModuleContext(4, profile, "Dashboard", "How much do I need to sell to break even?");
    expect(built.context).toMatch(/estimate/i);
    expect(built.context).toContain("2026-11");
    expect(built.context).not.toContain("17,500");
  });

  it("never substitutes today's result for an incomplete historical month", async () => {
    const built = await buildModuleContext(4, profile, "Dashboard", "Did I break even last month?");
    expect(built.context).toContain("can't confirm");
    expect(built.context).not.toMatch(/50,000|20,000|covered/);
    expect(built.basis).toBeNull();
    expect(built.actions).toEqual([]);
  });

  it("requests the exact historical month even outside the default trends window", async () => {
    read.mockResolvedValue({ ...data, history: [{ month: "2025-02", status: "reached", sales: 42000, target: 41000 }] });
    const built = await buildModuleContext(4, profile, "Dashboard", "Did I break even in February 2025?");
    expect(read).toHaveBeenCalledWith(4, 9, { startMonth: "2025-02", endMonth: "2025-02" });
    expect(built.context).toContain("41,000");
    expect(built.context).not.toContain("50,000");
  });

  it("does not publish a rounded 100% while any sales gap remains", async () => {
    read.mockResolvedValue({ ...data, sales: 49999.99, remaining: 0.01, progress: 100 });
    const built = await buildModuleContext(4, profile, "Dashboard", question);
    expect(built.context).toContain("0.01 more");
    expect(built.context).not.toContain("100%");
  });
});

const CHIP_QUESTIONS = [
  "Why is there a gap?",
  "How is the target set?",
  "Which bills count?",
  "What if sales increase?",
  "How did last month compare?",
] as const;

function chipData(overrides: Record<string, unknown> = {}) {
  return {
    month: "2026-12",
    asOf: "2026-12-05",
    basis: { expenseRecords: 4, salesRecords: 2 },
    status: "below_target" as const,
    target: 50000,
    remaining: 17500,
    salesAboveTarget: 0,
    sales: 32500,
    progress: 65,
    estimatedProfit: -10500,
    contributionMargin: 19500,
    marginRatio: 0.6,
    marginBasis: "this_month" as const,
    marginBasisMonth: "2026-12",
    marginPercent: 60,
    marginWarning: null,
    costs: {
      variable: 13000,
      fixed: 30000,
      recordedFixed: 28000,
      expectedBills: 2000,
      total: 43000,
    },
    excluded: { amount: 60000, count: 1 },
    pending: { amount: 0, count: 0, significant: false },
    undetermined: { amount: 0, count: 0 },
    undeterminedCost: { amount: 0, count: 0 },
    reviewReasons: [] as string[],
    salesTarget: {
      desiredProfit: null,
      monthly: null,
      daily: null,
      operatingDays: 26,
      dayBasis: "estimate" as const,
      marginRatio: 0.6,
      provisional: false,
      week: [],
    },
    categories: [
      { categoryId: 1, name: "Rent", costType: "FIXED" as const, amount: 20000 },
      { categoryId: 2, name: "Electricity", costType: "FIXED" as const, amount: 8000 },
      { categoryId: 3, name: "Ingredients", costType: "VARIABLE" as const, amount: 13000 },
    ],
    expectedBills: [
      { label: "Fiber Internet", dueDate: "2026-12-20", amount: 2000 },
    ],
    history: [
      { month: "2026-11", status: "reached" as const, sales: 42000, target: 36000 },
      { month: "2026-12", status: "in_progress" as const, sales: 32500, target: 50000 },
    ],
    insights: [],
    ...overrides,
  };
}

describe("Recovery Target chat chips", () => {
  beforeEach(() => {
    read.mockReset().mockResolvedValue(chipData());
  });

  it.each(CHIP_QUESTIONS)(
    "matches %s in a fresh Recovery Target chat and not in Dashboard",
    (chip) => {
      expect(matchesRecoveryQuestion(chip, "Recovery Target", [])).toBe(true);
      expect(matchesRecoveryQuestion(chip, "Dashboard", [])).toBe(false);
    },
  );

  it("explains the sales gap and underlying figures for 'Why is there a gap?'", async () => {
    const reply = await buildRecoveryReply(4, profile, "Why is there a gap?", []);
    expect(read).toHaveBeenCalledWith(4, 9, 3);
    for (const figure of ["17,500", "50,000", "32,500", "30,000", "13,000", "60%"]) {
      expect(reply.answer).toContain(figure);
    }
    expect(reply.basis).toEqual({ expenseRecords: 4, salesRecords: 2, from: "2026-12-01", to: "2026-12-05" });
  });

  it("explains how the target is calculated for 'How is the target set?'", async () => {
    const reply = await buildRecoveryReply(4, profile, "How is the target set?", []);
    expect(read).toHaveBeenCalledWith(4, 9, 3);
    for (const figure of ["30,000", "28,000", "2,000", "32,500", "13,000", "19,500", "60%", "50,000"]) {
      expect(reply.answer).toContain(figure);
    }
  });

  it("names recorded fixed categories and expected bills for 'Which bills count?'", async () => {
    const reply = await buildRecoveryReply(4, profile, "Which bills count?", []);
    expect(read).toHaveBeenCalledWith(4, 9, 3);
    for (const fact of ["30,000", "28,000", "2,000", "Rent", "20,000", "Electricity", "8,000", "Fiber Internet"]) {
      expect(reply.answer).toContain(fact);
    }
    expect(reply.answer).not.toContain("Ingredients");
  });

  it("still names expected bills for 'Which bills count?' when no fixed bills are recorded yet", async () => {
    read.mockResolvedValue(chipData({
      status: "exceeded",
      target: 3333.33,
      remaining: 0,
      salesAboveTarget: 29166.67,
      progress: 975,
      estimatedProfit: 17500,
      costs: { variable: 13000, fixed: 2000, recordedFixed: 0, expectedBills: 2000, total: 15000 },
      categories: [{ categoryId: 3, name: "Ingredients", costType: "VARIABLE", amount: 13000 }],
      expectedBills: [{ label: "Fiber Internet", dueDate: "2026-12-20", amount: 2000 }],
    }));
    const reply = await buildRecoveryReply(4, profile, "Which bills count?", []);
    expect(reply.answer).toContain("Fiber Internet");
    expect(reply.answer).toContain("2,000");
    expect(reply.answer).not.toContain("Ingredients");
  });

  it("projects a ₱5,000 sales increase at unchanged margin for 'What if sales increase?'", async () => {
    const reply = await buildRecoveryReply(4, profile, "What if sales increase?", []);
    expect(read).toHaveBeenCalledWith(4, 9, 3);
    expect(reply.answer).toContain("5,000");
    expect(reply.answer).toContain("60%");
    expect(reply.answer).toContain("7,500");
    expect(reply.answer).toMatch(/(?:loss[^.\n]*7,500|7,500[^.\n]*loss)/i);
  });

  it("preserves centavos so a 60% margin and -₱3,000.24 profit leave a ₱0.24 loss", async () => {
    read.mockResolvedValue(chipData({
      target: 37500.4,
      remaining: 5000.4,
      sales: 32500,
      progress: 86.7,
      estimatedProfit: -3000.24,
      contributionMargin: 19500,
      marginRatio: 0.6,
      marginPercent: 60,
      costs: {
        variable: 13000,
        fixed: 22500.24,
        recordedFixed: 20500.24,
        expectedBills: 2000,
        total: 35500.24,
      },
    }));
    const reply = await buildRecoveryReply(4, profile, "What if sales increase?", []);
    expect(reply.answer).toContain("5,000");
    expect(reply.answer).toContain("60%");
    expect(reply.answer).toMatch(/\b0\.24\b/);
    expect(reply.answer).toMatch(/(?:loss[^.\n]*\b0\.24\b|\b0\.24\b[^.\n]*loss)/i);
    expect(reply.answer).not.toMatch(/(?:profit[^.\n]*\b0\.24\b|\b0\.24\b[^.\n]*profit)/i);
  });

  it.each([
    [
      "needs_review (pending)",
      {
        status: "needs_review",
        remaining: null,
        pending: { count: 1, amount: 4200, significant: true },
        reviewReasons: ["Review pending expenses that could change this month's target."],
      },
    ],
    [
      "needs_review (previous-month margin)",
      {
        status: "needs_review",
        sales: 0,
        remaining: null,
        estimatedProfit: -30000,
        contributionMargin: 0,
        marginBasis: "previous_month",
        marginBasisMonth: "2026-11",
        costs: { variable: 0, fixed: 30000, recordedFixed: 28000, expectedBills: 2000, total: 30000 },
        reviewReasons: ["This estimate uses last month's margin until you record sales this week."],
      },
    ],
    [
      "no_positive_margin",
      {
        status: "no_positive_margin",
        target: null,
        remaining: null,
        sales: 10000,
        estimatedProfit: -31000,
        contributionMargin: -1000,
        marginRatio: -0.1,
        marginPercent: -10,
        marginWarning: "negative",
        costs: { variable: 11000, fixed: 30000, recordedFixed: 28000, expectedBills: 2000, total: 41000 },
      },
    ],
    [
      "insufficient_data",
      {
        status: "insufficient_data",
        target: null,
        remaining: null,
        sales: 0,
        estimatedProfit: -30000,
        contributionMargin: 0,
        marginRatio: null,
        marginPercent: null,
        costs: { variable: 0, fixed: 30000, recordedFixed: 28000, expectedBills: 2000, total: 30000 },
      },
    ],
  ])("omits the ₱5,000 hypothetical when recovery data is unreliable (%s)", async (_label, overrides) => {
    read.mockResolvedValue(chipData(overrides));
    const reply = await buildRecoveryReply(4, profile, "What if sales increase?", []);
    expect(reply.answer).not.toMatch(/\b(?:3,000|7,500|12,500|27,000|37,500|15,000|31,500)\b/);
    if ("reviewReasons" in overrides && Array.isArray(overrides.reviewReasons)) {
      expect(reply.answer).toContain(overrides.reviewReasons[0]);
    }
  });

  it("compares prior and current month figures for 'How did last month compare?'", async () => {
    const reply = await buildRecoveryReply(4, profile, "How did last month compare?", []);
    expect(read).toHaveBeenCalledWith(4, 9, expect.anything());
    for (const figure of ["42,000", "36,000", "32,500", "50,000"]) {
      expect(reply.answer).toContain(figure);
    }
    expect(reply.answer).toMatch(/november|2026-11|last month/i);
    expect(reply.answer).toMatch(/december|2026-12|this month/i);
  });

  it("does not publish an unconfirmed prior-month target for 'How did last month compare?'", async () => {
    read.mockResolvedValue(chipData({
      history: [
        { month: "2026-11", status: "needs_review", sales: 90000, target: 20000 },
        { month: "2026-12", status: "in_progress", sales: 32500, target: 50000 },
      ],
    }));
    const reply = await buildRecoveryReply(4, profile, "How did last month compare?", []);
    expect(reply.answer).not.toContain("20,000");
    expect(reply.answer).not.toMatch(/november[^.\n]*(?:covered|reached|fell short|above|matched)/i);
    expect(reply.answer).toMatch(/review|no confirmed|can['’]?t (?:confirm|say)/i);
  });
});
