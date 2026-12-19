import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findingCount: vi.fn(),
  findingFirst: vi.fn(),
  expenseReviewCount: vi.fn(),
  salesReviewCount: vi.fn(),
  payments: vi.fn(),
  behavior: vi.fn(),
  budget: vi.fn(),
  owned: vi.fn(),
  info: vi.fn(),
}));

vi.mock("../../src/config/prisma", () => ({
  prisma: {
    anomalyFinding: { count: mocks.findingCount, findFirst: mocks.findingFirst },
    expenseRecord: { count: mocks.expenseReviewCount },
    salesReferenceRecord: { count: mocks.salesReviewCount },
    recurringSchedule: { findMany: mocks.payments },
  },
}));
vi.mock("../../src/config/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: mocks.info, debug: vi.fn() } }));
vi.mock("../../src/services/insights.service", () => ({ getExpenseBehavior: mocks.behavior }));
vi.mock("../../src/services/budgetData.service", () => ({ getBudget: mocks.budget }));
vi.mock("../../src/services/ownedBusinessContext.service", () => ({ requireOwnedBusinessContext: mocks.owned }));
vi.mock("../../src/services/anomalyDetection/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/anomalyDetection/config")>()),
  RUNTIME_DETECTION_CONFIG: { featureFlags: { recurring: true } },
}));
vi.mock("../../src/lib/dates", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/dates")>()),
  resolveBusinessToday: () => new Date(Date.UTC(2026, 11, 8)),
}));

const { buildStarterQuestions, STATIC_STARTERS } = await import("../../src/services/aiStarters.service");

const day = (d: number) => new Date(Date.UTC(2026, 11, d));
const trend = (categoryName: string, current: number, previous: number) => ({
  categoryName, current, previous, percentChange: previous > 0 ? ((current - previous) / previous) * 100 : null,
});
const line = (status: string) => ({ status });
const budgetWith = (...statuses: string[]) => ({ total: { budget: 5000 }, categories: statuses.map(line), nextMonth: { total: 5200 } });
// Within budget everywhere: the quiet case, which adds no budget starter on the Dashboard.
const quietBudget = budgetWith("on_track");
const texts = async (...args: Parameters<typeof buildStarterQuestions>) => (await buildStarterQuestions(...args)).map((s) => s.text);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.owned.mockResolvedValue({ userId: 1, profile: { id: 9, timezone: "Asia/Manila" } });
  mocks.findingCount.mockResolvedValue(0);
  mocks.findingFirst.mockResolvedValue(null);
  mocks.expenseReviewCount.mockResolvedValue(0);
  mocks.salesReviewCount.mockResolvedValue(0);
  mocks.payments.mockResolvedValue([]);
  mocks.behavior.mockResolvedValue({ categoryTrends: [], unusualExpenses: [] });
  mocks.budget.mockResolvedValue(quietBudget);
});

describe("buildStarterQuestions", () => {
  it("falls back to the fixed set when nothing stands out", async () => {
    const starters = await buildStarterQuestions(1, 9, "Expense Insights");
    expect(starters.map((s) => s.text)).toEqual(STATIC_STARTERS["Expense Insights"]);
    expect(starters.every((s) => s.id === "static")).toBe(true);
  });

  it("asks about open findings and the biggest real category rise on Expense Insights", async () => {
    mocks.findingCount.mockResolvedValue(2);
    mocks.behavior.mockResolvedValue({
      categoryTrends: [trend("Stock", 9000, 6000), trend("Rent", 5000, 4800), trend("Snacks", 300, 100)],
      unusualExpenses: [],
    });
    expect(await texts(1, 9, "Expense Insights")).toEqual([
      "Which flagged expense should I check first?",
      "Why did my Stock spending go up?",
      "Why did my expenses increase?",
    ]);
  });

  it("analyses the page's period and names it in the question", async () => {
    mocks.behavior.mockResolvedValue({ categoryTrends: [trend("Stock", 9000, 6000)], unusualExpenses: [{}] });
    expect((await texts(1, 9, "Expense Insights", { period: { kind: "week" } })).slice(0, 2)).toEqual([
      "Why did my Stock spending go up this week?",
      "Which of my expenses look unusual this week?",
    ]);
    expect(mocks.behavior).toHaveBeenCalledWith(1, 9, { kind: "week" }, undefined, expect.anything());
  });

  it("names the page's period in the fixed questions that depend on it", async () => {
    expect(await texts(1, 9, "Expense Insights", { period: { kind: "month", month: "2026-03" } })).toEqual([
      "Why did my expenses increase in March 2026?",
      "Which category is highest in March 2026?",
      "How can I reduce my expenses?",
    ]);
  });

  it("puts the opened flag's question first on any screen", async () => {
    mocks.findingFirst.mockResolvedValueOnce({ type: "POSSIBLE_DUPLICATE", metadata: {} });
    expect((await texts(1, 9, "Expense Insights", { findingId: 4 }))[0]).toBe("Is this record entered twice?");
  });

  it("only names categories the chat context shows a change for, and drops unsafe names", async () => {
    mocks.behavior.mockResolvedValue({
      categoryTrends: [
        trend("A", 100, 100), trend("B", 100, 100), trend("C", 100, 100), trend("D", 100, 100),
        trend("Name\u0000that is far too long to fit on a button", 9000, 1000),
        trend("Sixth", 9000, 1000),
      ],
      unusualExpenses: [],
    });
    expect(await texts(1, 9, "Expense Insights")).toEqual(STATIC_STARTERS["Expense Insights"]);
  });

  it("keeps the findings question when the expense analysis fails", async () => {
    mocks.findingCount.mockResolvedValue(1);
    mocks.behavior.mockRejectedValue(new Error("boom"));
    expect((await texts(1, 9, "Expense Insights"))[0]).toBe("Which flagged expense should I check first?");
  });

  it("keeps the analysis questions when the findings count fails", async () => {
    mocks.findingCount.mockRejectedValue(new Error("boom"));
    mocks.behavior.mockResolvedValue({ categoryTrends: [], unusualExpenses: [{}] });
    expect((await texts(1, 9, "Expense Insights"))[0]).toBe("Which of my expenses look unusual?");
  });

  it("keeps Budget Target fallback questions focused on spending and limits", () => {
    expect(STATIC_STARTERS["Budget Target"]).toContain("How much is left for everyday expenses?");
    expect(STATIC_STARTERS["Budget Target"].join(" ")).not.toMatch(/\b(cut|reduce)\b/i);
  });

  it("asks how to set a budget when there is none, on Budget Target and the Dashboard", async () => {
    mocks.budget.mockResolvedValue({ total: { budget: 0 }, categories: [], nextMonth: { total: 0 } });
    expect((await texts(1, 9, "Budget Target"))[0]).toBe("How do I set my monthly budget?");
    expect((await texts(1, 9, "Dashboard"))[0]).toBe("How do I set my monthly budget?");
    expect(mocks.budget).toHaveBeenCalledWith(1, 9);
  });

  it("asks about categories over or heading over budget, then next month", async () => {
    mocks.budget.mockResolvedValue(budgetWith("on_track", "at_risk", "over"));
    expect(await texts(1, 9, "Budget Target")).toEqual([
      "Which category is over budget?",
      "Which category may go over budget?",
      "What should my budget be next month?",
    ]);
  });

  it("asks what is left to spend when every category is on track", async () => {
    mocks.budget.mockResolvedValue(budgetWith("on_track", "no_budget"));
    expect((await texts(1, 9, "Budget Target")).slice(0, 2)).toEqual([
      "How much can I still spend this month?",
      "What should my budget be next month?",
    ]);
  });

  it("turns the next repeating payment into a Spending Impact what-if, skipping overdue ones", async () => {
    mocks.payments.mockResolvedValue([
      { expectedAmount: 800, nextDueDate: day(1), category: { name: "Water" } },
      { expectedAmount: "5000.40", nextDueDate: day(15), category: { name: "Rent" } },
    ]);
    expect((await texts(1, 9, "Spending Impact"))[0]).toBe("What if I pay ₱5,000.40 for Rent now?");
  });

  it("asks about a flag's duplicate or its usual amount on Records Review", async () => {
    mocks.findingFirst.mockResolvedValueOnce({ type: "POSSIBLE_DUPLICATE", metadata: {} });
    expect((await texts(1, 9, "Records Review", { findingId: 4 }))[0]).toBe("Is this record entered twice?");
    expect(mocks.findingFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 4, businessProfileId: 9,
        NOT: expect.arrayContaining([{ status: "SHADOW" }, { type: "ML_OUTLIER" }]),
      }),
    }));
    mocks.findingFirst.mockResolvedValueOnce({ type: "AMOUNT_OUTLIER", metadata: { categoryMean: 400, historyCount: 6 } });
    expect((await texts(1, 9, "Records Review", { findingId: 4 }))[0]).toBe("Is this amount normal for this category?");
    expect(await texts(1, 9, "Records Review")).toEqual(STATIC_STARTERS["Records Review"]);
  });

  it("looks across every area on the Dashboard, review first", async () => {
    mocks.expenseReviewCount.mockResolvedValue(1);
    mocks.findingCount.mockResolvedValue(3);
    mocks.budget.mockResolvedValue(budgetWith("over"));
    mocks.behavior.mockResolvedValue({ categoryTrends: [trend("Stock", 9000, 6000)], unusualExpenses: [] });
    mocks.payments.mockResolvedValue([{ expectedAmount: 800, nextDueDate: day(1), category: { name: "Water" } }]);
    expect(await texts(1, 9, "Dashboard")).toEqual([
      "Which records need checking first?",
      "Which category is over budget?",
      "Why did my Stock spending go up?",
    ]);
  });

  it("fills a quiet Dashboard with the overdue payment", async () => {
    mocks.payments.mockResolvedValue([{ expectedAmount: 800, nextDueDate: day(1), category: { name: "Water" } }]);
    expect((await texts(1, 9, "Dashboard"))[0]).toBe("Did I already pay my Water bill?");
  });

  it("keeps healthy signals when one loader fails", async () => {
    mocks.behavior.mockRejectedValue(new Error("boom"));
    mocks.budget.mockResolvedValue(budgetWith("over"));
    expect((await texts(1, 9, "Dashboard"))[0]).toBe("Which category is over budget?");
  });

  it("logs which signals were shown, without names or amounts", async () => {
    mocks.behavior.mockResolvedValue({ categoryTrends: [trend("Stock", 9000, 6000)], unusualExpenses: [] });
    await buildStarterQuestions(1, 9, "Expense Insights");
    expect(mocks.info).toHaveBeenCalledWith(
      { event: "ask_starters_shown", module: "Expense Insights", signals: ["category-rise", "static", "static"] },
      expect.any(String),
    );
  });

  it("does not hide an ownership failure behind the fixed set", async () => {
    mocks.owned.mockRejectedValue(new Error("Not found"));
    await expect(buildStarterQuestions(1, 9, "Dashboard")).rejects.toThrow("Not found");
    expect(mocks.behavior).not.toHaveBeenCalled();
  });
});
