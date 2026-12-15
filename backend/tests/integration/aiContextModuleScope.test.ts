import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../src/config/prisma";
import * as expenses from "../../src/services/expenseRecord.service";
import * as sales from "../../src/services/salesRecord.service";
import {
  buildModuleContext,
  INTERACTION_MODULES,
  MAX_AI_ANALYSIS_CATEGORIES,
  MAX_AI_CONTEXT_BYTES,
  MAX_AI_INSUFFICIENT_HISTORY_CATEGORIES,
} from "../../src/services/aiContext.service";
import { getExpenseBehavior } from "../../src/services/insights.service";
import {
  businessDayOffset,
  disconnectDb,
  makeOwnerWithProfile,
  resetDb,
  utcDay,
  utcDayString,
} from "../setup/testDb";

/**
 * Guards the module-scoping contract of the Ask FinSight context.
 *
 * Dashboard is deliberately WIDE (its conversation wanders across expense
 * behaviour, this month's budget and the review queue); every other module is
 * deliberately NARROW, and that narrowness is the reason an expense-behaviour
 * question is not answered with recovery arithmetic. Both halves are asserted
 * here — widening the narrow modules by accident is the silent regression this
 * file exists to catch.
 */

const DASHBOARD_SECTION = "=== DASHBOARD SUMMARY";
const EXPENSE_SECTION = "=== EXPENSE BEHAVIOR DETAIL ===";
const BUDGET_SECTION = "=== BUDGET TARGET (this month to date) ===";
const REVIEW_SECTION = "=== RECORDS NEEDING REVIEW ===";
const IMPACT_SECTION = "=== SPENDING IMPACT ===";

let ctx: Awaited<ReturnType<typeof makeOwnerWithProfile>>;

beforeEach(async () => {
  await resetDb();
  ctx = await makeOwnerWithProfile(
    { availableFunds: 48500, expectedMonthlyExpenses: 125000, operatingDays: 25, largeExpenseThresholdPercent: 25 },
    ["Inventory", "Utilities"]
  );
  // A little real activity so none of the blocks collapse to their empty-state
  // wording — an empty context would pass the section-marker assertions for
  // the wrong reason.
  for (let i = 1; i <= 4; i += 1) {
    await expenses.createExpenseRecord(ctx.user.id, {
      businessProfileId: ctx.profile.id,
      categoryId: ctx.categories.Inventory!,
      date: utcDayString(-i),
      description: `Rice sack ${i}`,
      amount: 1200 + i * 10,
    });
  }
  await sales.createSalesRecord(ctx.user.id, {
    businessProfileId: ctx.profile.id,
    date: utcDayString(0),
    description: "Daily sales",
    amount: 3000,
  });
});

afterAll(disconnectDb);

async function contextFor(module: (typeof INTERACTION_MODULES)[number], question = "how am I doing?") {
  const profile = await prisma.businessProfile.findUniqueOrThrow({ where: { id: ctx.profile.id } });
  const { context } = await buildModuleContext(ctx.user.id, profile, module, question);
  return context;
}

describe("Dashboard context is the wide one", () => {
  it("carries the dashboard summary plus expense, budget and review detail", async () => {
    const context = await contextFor("Dashboard");
    expect(context).toContain(DASHBOARD_SECTION);
    expect(context).toContain(EXPENSE_SECTION);
    expect(context).toContain(BUDGET_SECTION);
    expect(context).toContain(REVIEW_SECTION);
  });

  it("leads with the dashboard summary and reads the rest as supporting detail", async () => {
    const context = await contextFor("Dashboard");
    const order = [DASHBOARD_SECTION, EXPENSE_SECTION, BUDGET_SECTION, REVIEW_SECTION].map((s) =>
      context.indexOf(s)
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("excludes the scenario-driven spending-impact block", async () => {
    // That block is meaningless without a planned purchase parsed out of the
    // question, so including it unconditionally would be the largest block in
    // the context and pure noise.
    const context = await contextFor("Dashboard", "should I buy a new freezer for 20,000?");
    expect(context).not.toContain(IMPACT_SECTION);
  });

  it("calculates an explicit what-if purchase and offers to open it in Spending Impact", async () => {
    const profile = await prisma.businessProfile.findUniqueOrThrow({ where: { id: ctx.profile.id } });
    const { context, scenario, actions } = await buildModuleContext(
      ctx.user.id,
      profile,
      "Dashboard",
      "if I buy a freezer for 20,000 what happens?"
    );
    expect(scenario?.amount).toBe(20000);
    expect(context).toContain(IMPACT_SECTION);
    expect(context).toContain("Planned amount detected: PHP 20,000.00");
    expect(context).not.toMatch(/Do not invite questions about planned purchases/i);
    expect(actions).toContainEqual({ kind: "open-spending-impact", amount: 20000, label: "Open this in Spending Impact" });
  });

  it.each([
    "how much did I spend on rice over 1,000?",
    "what if I sell 3,000 a day?",
  ])("does not treat %s as a planned purchase", async (question) => {
    const profile = await prisma.businessProfile.findUniqueOrThrow({ where: { id: ctx.profile.id } });
    const { context, scenario } = await buildModuleContext(ctx.user.id, profile, "Dashboard", question);
    expect(scenario).toBeUndefined();
    expect(context).not.toContain(IMPACT_SECTION);
  });
});

describe("the other modules stay narrow", () => {
  it("Expense Insights carries only its own detail block", async () => {
    const context = await contextFor("Expense Insights", "why is inventory so high?");
    expect(context).toContain(EXPENSE_SECTION);
    expect(context).not.toContain(BUDGET_SECTION);
    expect(context).not.toContain(REVIEW_SECTION);
    expect(context).not.toContain(DASHBOARD_SECTION);
    expect(context).not.toContain(IMPACT_SECTION);
  });

  it("Budget Target carries only its own detail block", async () => {
    const context = await contextFor("Budget Target", "am I within budget?");
    expect(context).toContain(BUDGET_SECTION);
    expect(context).not.toContain(EXPENSE_SECTION);
    expect(context).not.toContain(REVIEW_SECTION);
    expect(context).not.toContain(DASHBOARD_SECTION);
  });

  it("keeps expense reduction simulations out of Budget Target", async () => {
    const context = await contextFor("Budget Target", "What if I cut Inventory by 10%?");
    expect(context).toContain(BUDGET_SECTION);
    expect(context).not.toContain("=== COST-CUT WHAT-IF");
    expect(context).toContain("Do not recommend spending cuts");
  });

  it("gives the budget block one amount per line, each naming what it is", async () => {
    await prisma.categoryBudget.create({
      data: {
        businessProfileId: ctx.profile.id,
        categoryId: ctx.categories.Inventory!,
        month: new Date(`${utcDayString(0).slice(0, 7)}-01T00:00:00.000Z`),
        amount: 2000,
      },
    });
    const context = await contextFor("Budget Target", "am I within budget?");
    const section = context.slice(context.indexOf(BUDGET_SECTION)).split("\n=== ")[0]!;
    expect(section).toContain("Budget for this month: PHP 2,000.00");
    expect(section).toContain("- Inventory budget: PHP 2,000.00");
    for (const line of section.split("\n")) {
      expect(line.match(/PHP [\d,]+\.\d{2}/g)?.length ?? 0, line).toBeLessThanOrEqual(1);
    }
  });

  it("Records Review carries only its own detail block", async () => {
    const context = await contextFor("Records Review", "explain this flag");
    expect(context).toContain(REVIEW_SECTION);
    expect(context).not.toContain(EXPENSE_SECTION);
    expect(context).not.toContain(BUDGET_SECTION);
    expect(context).not.toContain(DASHBOARD_SECTION);
  });

  it("Spending Impact carries only its own detail block, and still parses the scenario", async () => {
    const profile = await prisma.businessProfile.findUniqueOrThrow({ where: { id: ctx.profile.id } });
    const { context, scenario } = await buildModuleContext(
      ctx.user.id,
      profile,
      "Spending Impact",
      "what if I buy a freezer for 20,000?"
    );
    expect(context).toContain(IMPACT_SECTION);
    expect(context).not.toContain(EXPENSE_SECTION);
    expect(context).not.toContain(BUDGET_SECTION);
    expect(context).not.toContain(REVIEW_SECTION);
    expect(context).not.toContain(DASHBOARD_SECTION);
    expect(scenario?.amount).toBe(20000);
  });
});

describe("bounded category context", () => {
  it("keeps 40 sparse categories bounded while reporting the exact omitted count", async () => {
    await prisma.expenseRecord.deleteMany({ where: { businessProfileId: ctx.profile.id } });
    const names = Array.from(
      { length: 40 },
      (_, index) => `Sparse ${String(index + 1).padStart(2, "0")} ${"owner-controlled ".repeat(4)}`.slice(0, 100),
    );
    await prisma.expenseCategory.createMany({
      data: names.map((name) => ({ businessProfileId: ctx.profile.id, name })),
    });
    const categories = await prisma.expenseCategory.findMany({
      where: { businessProfileId: ctx.profile.id, name: { startsWith: "Sparse " } },
      orderBy: { name: "asc" },
    });
    const date = utcDay(businessDayOffset(ctx.profile.timezone));
    await prisma.expenseRecord.createMany({
      data: categories.map((category, index) => ({
        businessProfileId: ctx.profile.id,
        categoryId: category.id,
        date,
        description: `Sparse category expense ${index + 1}`,
        amount: index + 1,
        source: "MANUAL_ENTRY",
        reviewStatus: "Reviewed",
      })),
    });

    const behavior = await getExpenseBehavior(ctx.user.id, ctx.profile.id, 30, undefined, {
      maximumAnalysisCategories: MAX_AI_ANALYSIS_CATEGORIES,
    });
    expect(behavior.totals.current).toBe(820);
    expect(behavior.categoryTrends).toHaveLength(MAX_AI_ANALYSIS_CATEGORIES);
    expect(behavior.categoryTrends.map((trend) => trend.current)).toEqual(
      Array.from({ length: MAX_AI_ANALYSIS_CATEGORIES }, (_, index) => 40 - index),
    );
    expect(behavior.analysisCoverage).toEqual({
      eligibleCategoryCount: 40,
      analyzedCategoryCount: MAX_AI_ANALYSIS_CATEGORIES,
      omittedCategoryCount: 15,
      insufficientHistoryCategoryCount: 40,
    });

    const profile = await prisma.businessProfile.findUniqueOrThrow({ where: { id: ctx.profile.id } });
    const { context } = await buildModuleContext(ctx.user.id, profile, "Expense Insights", "How is spending?");
    expect(Buffer.byteLength(context, "utf8")).toBeLessThanOrEqual(MAX_AI_CONTEXT_BYTES);
    expect(context).toContain("Total recorded expenses this period: PHP 820.00");
    expect(context).toContain(
      `${40 - MAX_AI_INSUFFICIENT_HISTORY_CATEGORIES} additional categories were omitted.`,
    );
  });
});

describe("steering line", () => {
  it("tells the Dashboard model it may range across the wider context", async () => {
    const context = await contextFor("Dashboard");
    expect(context).toContain("looking at the Dashboard screen");
    expect(context).toMatch(/expense behaviour, this month's budget and review queue/i);
    // Planned purchases belong to Spending Impact's scenario path, which is
    // not in this context — the model must not invite them here.
    expect(context).toMatch(/Do not invite questions about planned purchases/i);
    expect(context).not.toContain("Stay scoped to that");
  });

  it.each(["Expense Insights", "Budget Target", "Spending Impact", "Records Review"] as const)(
    "keeps the original narrow steering wording for %s",
    async (module) => {
      const context = await contextFor(module, "what if I buy a freezer for 20,000?");
      expect(context).toContain(
        `The owner is currently looking at the ${module} screen. Stay scoped to that unless they clearly ask about something else in this context.`
      );
    }
  );
});
