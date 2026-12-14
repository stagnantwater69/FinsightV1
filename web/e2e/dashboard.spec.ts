/**
 * Mocked-network E2E coverage for the dashboard's period switch and
 * recalculation.
 *
 * As with the other new specs in this directory, no real Supabase project or
 * FinSight backend is involved — every request the app makes is intercepted
 * with `page.route()` and answered with hand-written JSON shaped to
 * `web/src/lib/types.ts`. See mocks.ts for the shared session/context setup.
 */
import { expect, test } from "@playwright/test";
import { loginViaUi, mockBackendSession, mockSupabaseAuth, skipTour, TEST_BUSINESS_PROFILE } from "./mocks";
import type { DashboardSummary, ExpenseBehavior, ReductionOpportunity } from "../src/lib/types";

function summaryFor(period: "week" | "month" | "all"): DashboardSummary {
  // Distinct, easy-to-tell-apart totals per window so the assertions prove
  // the UI actually re-rendered with the new response rather than reusing
  // stale numbers.
  const byPeriod: Record<number, { expenses: number; sales: number }> = {
    1: { expenses: 500, sales: 1200 },
    7: { expenses: 4500, sales: 9800 },
    30: { expenses: 18000, sales: 42000 },
    0: { expenses: 210000, sales: 480000 },
  };
  const periodDays = period === "week" ? 7 : period === "all" ? 0 : 30;
  const { expenses, sales } = byPeriod[periodDays];
  return {
    periodDays,
    periodStart: "2026-07-01",
    periodEnd: "2026-08-01",
    overview: {
      availableFunds: TEST_BUSINESS_PROFILE.availableFunds,
      totalExpenses: expenses,
      totalSalesReference: sales,
    },
    expenseCategoryBreakdown: [{ categoryId: 100, categoryName: "Inventory", total: expenses, percent: 100 }],
    recordsNeedingReview: 0,
    alerts: [],
    lifetime: { recordCount: 42, latestRecordDate: "2026-08-01" },
  };
}

const EMPTY_BEHAVIOR: ExpenseBehavior = {
  periodStart: "2026-07-01",
  periodEnd: "2026-08-01",
  previousPeriodStart: "2026-06-01",
  previousPeriodEnd: "2026-07-01",
  periodDays: 30,
  totals: { current: 0, previous: 0 },
  dailyTotals: [],
  categoryTrends: [],
  unusualExpenses: [],
  insufficientHistoryCategories: [],
};

test.beforeEach(async ({ page }) => {
  await skipTour(page);
  await mockSupabaseAuth(page);
  await mockBackendSession(page);
  await loginViaUi(page);

  await page.route("**/dashboard/summary**", async (route) => {
    const url = new URL(route.request().url());
    const period = (url.searchParams.get("period") ?? "week") as "week" | "month" | "all";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(summaryFor(period)),
    });
  });
  await page.route("**/dashboard/cashflow**", (route) => route.fulfill({ json: { granularity: "monthly", points: [] } }));
  await page.route("**/insights/expense-overview**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("view") === "detail") return route.fallback();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      view: "dashboard",
      comparison: {
        status: "available",
        data: { totals: EMPTY_BEHAVIOR.totals, categoryTrends: EMPTY_BEHAVIOR.categoryTrends },
      },
      topOpportunity: { status: "available", data: null },
    }) });
  });
});

test("switching the dashboard period recalculates the displayed totals", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();

  await expect(page.getByText("₱4,500.00").first()).toBeVisible();
  await expect(page.getByText("₱9,800.00").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "This week" })).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "All time" }).click();
  await expect(page.getByText("₱210,000.00").first()).toBeVisible();
  await expect(page.getByText("₱480,000.00").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "All time" })).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "This week" }).click();
  await expect(page.getByText("₱4,500.00").first()).toBeVisible();
});

test("aligns KPI amounts and dividers across each row", async ({ page }) => {
  await page.route("**/dashboard/summary**", (route) => {
    const summary = summaryFor("week");
    return route.fulfill({ json: {
      ...summary,
      overview: {
        ...summary.overview,
        availableFunds: 98_765_432.1,
        availableFundsCalculation: {
          calculatedAmount: 98_765_432.1,
          baselineAmount: 98_760_132.1,
          baselineAt: "2026-06-24T00:00:00.000Z",
          baselineDate: "2026-06-24",
          confirmedSalesAdded: 9800,
          confirmedExpensesDeducted: 4500,
          confirmedSalesRecordCount: 2,
          confirmedExpenseRecordCount: 2,
          asOfDate: "2026-07-01",
        },
      },
      periodComparison: {
        previousStart: "2026-06-24",
        previousEnd: "2026-06-30",
        sales: { previous: 4900, changeAmount: 4900, changePercent: 100 },
        expenses: { previous: 3000, changeAmount: 1500, changePercent: 50 },
        net: { previous: 1900, changeAmount: 3400, changePercent: 178.9 },
      },
    } });
  });
  await page.setViewportSize({ width: 1536, height: 960 });
  await page.goto("/dashboard");
  const figures = page.getByRole("region", { name: "Key figures" });
  await expect(figures.getByText("₱98,765,432.10")).toBeVisible();
  const cards = figures.locator(":scope > div");
  await expect(cards).toHaveCount(4);

  for (const [width, columns] of [[1536, 4], [390, 2]]) {
    await page.setViewportSize({ width, height: 960 });
    await figures.scrollIntoViewIfNeeded();
    await expect.poll(async () => {
      const positions = await cards.evaluateAll((tiles) => tiles.map((tile) => {
        const amount = tile.querySelector("p.figure")!;
        const footer = amount.parentElement!.nextElementSibling!;
        return {
          top: tile.getBoundingClientRect().top,
          amount: amount.getBoundingClientRect().top,
          divider: footer.getBoundingClientRect().top,
          fits: [amount, footer].every((piece) => piece.scrollWidth <= piece.clientWidth),
        };
      }));
      return positions.every((card, index) => {
        const row = positions[index - index % columns];
        return card.fits && card.top === row.top && card.amount === row.amount && card.divider === row.divider;
      });
    }, { message: `KPI rows align and fit at ${width}px` }).toBe(true);
  }
});

test("opens Net guidance and keeps gross margin scoped to the selected period", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  let chatSends = 0;
  await page.route("**/ai/conversations**", async (route) => {
    if (route.request().method() === "POST") chatSends += 1;
    await route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.route("**/ai/starters**", (route) => route.fulfill({ json: { starters: [] } }));
  await page.goto("/dashboard");
  const trigger = page.getByRole("button", { name: "How can I improve this?" });
  await trigger.click();

  const dialog = page.getByRole("dialog", { name: "Improve your Net" });
  await expect(dialog.getByText("₱9,800.00", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("definition").filter({ hasText: "₱4,500.00" })).toBeVisible();
  await expect.poll(() => dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: "Calculate gross margin" }).click();
  const cost = dialog.getByLabel("Cost of goods sold", { exact: true });
  await cost.fill("4900");
  await expect(dialog.getByText(/^50(?:\.0+)?%$/)).toBeVisible();
  await cost.fill("19600");
  await expect(dialog.getByText(/^[-−]100(?:\.0+)?%$/)).toBeVisible();
  await cost.fill("0");
  await expect(dialog.getByText(/^100(?:\.0+)?%$/)).toBeVisible();
  await cost.fill("1.234");
  await expect(cost).toHaveAttribute("aria-invalid", "true");
  await cost.fill("");
  await expect(dialog.getByText(/^100(?:\.0+)?%$/)).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.getByRole("button", { name: "All time" }).click();
  await trigger.click();
  await expect(dialog.getByText("₱480,000.00", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Calculate gross margin" })).toHaveCount(0);

  await dialog.getByRole("button", { name: "Ask FinSight" }).click();
  await expect(dialog).toHaveCount(0);
  const draft = page.getByPlaceholder("Ask about your numbers…");
  await expect(draft).toHaveValue("How can I improve my Net across all time?");
  await draft.fill("Which expenses should I check?");
  await expect(draft).toHaveValue("Which expenses should I check?");
  expect(chatSends).toBe(0);
});

test("opens Reduction opportunities for the month selected on the dashboard", async ({ page }) => {
  const opportunity: ReductionOpportunity = {
    id: "inventory-check",
    type: "CATEGORY_PRESSURE",
    categoryId: 100,
    categoryName: "Inventory",
    priority: "high",
    confidence: "strong",
    observation: "Inventory expenses went up.",
    rationale: "Inventory accounts for most expenses this month.",
    evidence: {
      currentAmount: 18_000, previousAmount: 15_000, changeAmount: 3_000, changePercent: 20,
      expenseSharePercent: 100, recordCount: 8, unusualRecordCount: 0, possibleDuplicateCount: 0,
    },
    costBehavior: "variable",
    suggestedChecks: [],
    relatedRecordIds: [1],
    limitations: [],
  };
  await page.route("**/records/months**", (route) => route.fulfill({ json: { months: ["2026-08", "2026-07"] } }));
  await page.route("**/records/flagged/count**", (route) => route.fulfill({ json: { expenses: 0, sales: 0, total: 0 } }));
  await page.route("**/insights/findings**", (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route("**/insights/recurring-patterns**", (route) => route.fulfill({ json: [] }));
  await page.route("**/insights/recurring-schedules**", (route) => route.fulfill({ json: [] }));
  await page.route("**/insights/expense-overview**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("month") !== "2026-07") return route.fallback();
    if (params.get("view") === "detail") {
      return route.fulfill({ json: {
        view: "detail",
        behavior: { status: "available", data: EMPTY_BEHAVIOR },
        opportunities: { status: "available", data: {
          period: { days: 31, start: "2026-07-01", end: "2026-07-31" },
          dataQuality: { status: "sufficient", currentRecordCount: 8, previousRecordCount: 9, message: null },
          opportunities: [opportunity],
          detectorVersion: "e2e-fixture",
        } },
      } });
    }
    return route.fulfill({ json: {
      view: "dashboard",
      comparison: { status: "available", data: { totals: EMPTY_BEHAVIOR.totals, categoryTrends: [] } },
      topOpportunity: { status: "available", data: opportunity },
    } });
  });

  await page.goto("/dashboard");
  await page.getByRole("combobox", { name: "Month" }).click();
  await page.getByRole("option", { name: "July 2026", exact: true }).click();
  await page.getByRole("button", { name: "How can I improve this?" }).click();
  const dialog = page.getByRole("dialog", { name: "Improve your Net" });
  await expect(dialog.getByText(opportunity.observation)).toBeVisible();

  const detail = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname.endsWith("/insights/expense-overview") && url.searchParams.get("view") === "detail" &&
      url.searchParams.get("month") === "2026-07" && url.searchParams.get("businessProfileId") === String(TEST_BUSINESS_PROFILE.id);
  });
  await dialog.getByRole("link", { name: /reduction opportunities/i }).click();
  await detail;
  await expect(page).toHaveURL(/#expense-opportunities$/);
  const opportunities = page.getByRole("region", { name: "Reduction opportunities" });
  await expect(opportunities.getByRole("heading", { name: "Reduction opportunities" })).toBeVisible();
  await expect(opportunities.getByText(opportunity.observation).filter({ visible: true })).toBeVisible();
});
