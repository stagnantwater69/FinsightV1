// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { ExpenseInsight } from "./ExpenseInsight";
import type {
  AnomalyFinding,
  BusinessProfile,
  ExpenseBehavior,
  FinancialPosition,
  ReductionOpportunity,
  ReductionOpportunityResponse,
  RecurringPattern,
  RecurringSchedule,
} from "../lib/types";
import type { DetailExpenseOverview } from "../lib/expenseOverview";
import { beginServerStateSession, endServerStateSession, invalidateServerState } from "../lib/serverStateCache";
import { routeDataRequests } from "../lib/routeDataRequests";
import { cachedApiGet } from "../lib/serverStateApi";

/**
 * THE REGRESSION THIS FILE EXISTS FOR.
 *
 * `load()` once awaited its core and supporting endpoints in one `Promise.all`. `Promise.all`
 * rejects the moment ANY member rejects and discards the responses that already
 * arrived — so when `/insights/recurring-schedules` went dark behind its server
 * feature flag (404 by design, so an unshipped feature is not advertised), the
 * whole page collapsed to an error banner: no KPI row, no charts, no category
 * table, no flags. An optional panel at the bottom of the page destroyed
 * everything above it.
 *
 * The schedules tests cover both transient request failures and a definitive
 * 404 from the feature gate. Other supplemental panels remain status-agnostic.
 */

const behavior: ExpenseBehavior = {
  periodStart: "2026-01-01T00:00:00.000Z",
  periodEnd: "2026-01-31T00:00:00.000Z",
  previousPeriodStart: "2025-12-01T00:00:00.000Z",
  previousPeriodEnd: "2025-12-31T00:00:00.000Z",
  periodDays: 30,
  totals: { current: 12000, previous: 9000 },
  dailyTotals: [],
  categoryTrends: [
    {
      categoryId: 1,
      categoryName: "Inventory",
      current: 12000,
      previous: 9000,
      direction: "up",
      change: 3000,
      percentChange: 33.3,
      recordCount: 4,
    },
  ],
  unusualExpenses: [],
  insufficientHistoryCategories: [],
  latestExpenseDate: new Date().toISOString(),
};

const candidate: RecurringPattern = {
  id: 7,
  description: "Warehouse rent",
  vendor: null,
  intervalDays: 30,
  expectedAmount: 9500,
  confidence: 0.9,
  nextExpectedDate: "2026-02-01T00:00:00.000Z",
  status: "CANDIDATE",
  category: { name: "Rent" },
};

const schedule: RecurringSchedule = {
  id: 3,
  businessProfileId: 1,
  categoryId: 1,
  categoryName: "Rent",
  label: "Warehouse rent",
  vendor: null,
  intervalDays: 30,
  expectedAmount: 9500,
  amountTolerance: 0.1,
  nextDueDate: "2026-02-01T00:00:00.000Z",
  lastRecordedDate: null,
  isActive: true,
  sourcePatternId: 7,
  dueState: "SCHEDULED",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const profile = {
  id: 1,
  name: "Sari-sari",
  availableFunds: 50000,
  expectedMonthlyExpenses: 20000,
  largeExpenseThresholdPercent: 20,
} as unknown as BusinessProfile;

/** Mutable so a test can simulate switching business profiles mid-render. */
let selectedProfile: BusinessProfile = profile;

function financialPosition(
  calculatedAmount = profile.availableFunds,
): FinancialPosition {
  const confirmedSalesAdded = Math.max(
    0,
    calculatedAmount - profile.availableFunds,
  );
  const confirmedExpensesDeducted = Math.max(
    0,
    profile.availableFunds - calculatedAmount,
  );
  return {
    asOfDate: "2026-10-01",
    availableFunds: {
      calculatedAmount,
      baselineAmount: profile.availableFunds,
      baselineAt: "2026-08-01T00:00:00.000Z",
      baselineDate: "2026-08-01",
      confirmedSalesAdded,
      confirmedExpensesDeducted,
      confirmedSalesRecordCount: confirmedSalesAdded > 0 ? 1 : 0,
      confirmedExpenseRecordCount: confirmedExpensesDeducted > 0 ? 1 : 0,
      asOfDate: "2026-10-01",
    },
    monthlyExpenseBasis: {
      amount: 20_000,
      source: "owner_estimate",
      sourceMonth: null,
      ownerEstimate: 20_000,
      eligibleRecordCount: 0,
      recordsCompleteThroughMonth: null,
      recordsCompleteThroughConfirmedAt: null,
    },
    previousMonth: { month: "2026-09", recordedAmount: 0, recordCount: 0, awaitingReviewCount: 0, missingBills: [] },
    ownerEstimate: { amount: 20_000, sourceMonth: null },
    estimateCandidate: null,
  };
}

// Deliberately a DIFFERENT category name/amount from the `behavior` fixture's
// "Inventory" — the KPI row and category table already print "Inventory" and
// "₱12,000.00" from `behavior`, and a card that happened to repeat both would
// make assertions on this panel ambiguous for reasons that have nothing to do
// with this panel.
function makeOpportunity(
  overrides: Partial<ReductionOpportunity> = {},
): ReductionOpportunity {
  return {
    id: "opp-1",
    type: "CATEGORY_PRESSURE",
    categoryId: 3,
    categoryName: "Office Supplies",
    priority: "high",
    confidence: "strong",
    observation:
      "Office Supplies made up a large share of expenses this period.",
    rationale: "Office Supplies crossed the high-share threshold this period.",
    evidence: {
      currentAmount: 7654,
      previousAmount: 5000,
      changeAmount: 2654,
      changePercent: 53.1,
      expenseSharePercent: 22.5,
      recordCount: 4,
      unusualRecordCount: 0,
      possibleDuplicateCount: 0,
    },
    costBehavior: "unclassified",
    suggestedChecks: ["Review the records contributing most to this category."],
    relatedRecordIds: [101, 102],
    limitations: [],
    ...overrides,
  };
}

function reductionResponse(
  overrides: Partial<ReductionOpportunityResponse> = {},
): ReductionOpportunityResponse {
  return {
    period: {
      days: 30,
      start: "2026-01-01T00:00:00.000Z",
      end: "2026-01-31T00:00:00.000Z",
    },
    dataQuality: {
      status: "sufficient",
      currentRecordCount: 10,
      previousRecordCount: 8,
      message: null,
    },
    opportunities: [makeOpportunity()],
    detectorVersion: "v1",
    ...overrides,
  };
}

/** Per-URL responses. A handler that throws stands for ANY failure — 404 from
 *  the feature gate, 500, or the request never leaving the device. */
type GetConfig = { params?: Record<string, unknown>; signal?: AbortSignal };
let handlers: Record<string, (config?: GetConfig) => unknown>;
/** Every GET, with its query, so the period sent can be asserted. */
let getCalls: { url: string; params: Record<string, unknown> }[] = [];

function ok<T>(data: T) {
  return () => ({ data });
}

function failing() {
  return () => {
    throw new Error("Request failed with status code 404");
  };
}

function notFound() {
  return () => {
    throw Object.assign(new Error("Request failed with status code 404"), {
      isAxiosError: true,
      response: { status: 404, data: { error: "Not found" } },
    });
  };
}

function detailOverview(
  behaviorPanel: DetailExpenseOverview["behavior"] = {
    status: "available",
    data: behavior,
  },
  opportunitiesPanel: DetailExpenseOverview["opportunities"] = {
    status: "available",
    data: reductionResponse({ opportunities: [] }),
  },
): DetailExpenseOverview {
  return {
    view: "detail",
    behavior: behaviorPanel,
    opportunities: opportunitiesPanel,
  };
}

function setOverview(
  nextBehavior: ExpenseBehavior = behavior,
  nextOpportunities: ReductionOpportunityResponse = reductionResponse({ opportunities: [] }),
) {
  handlers["/insights/expense-overview"] = ok(
    detailOverview(
      { status: "available", data: nextBehavior },
      { status: "available", data: nextOpportunities },
    ),
  );
}

/**
 * POST payloads captured by URL, for the reduction-simulation tests below —
 * asserting on what the CLIENT sent, not just what it rendered afterwards.
 */
let postCalls: { url: string; body: unknown }[];
let postHandlers: Record<string, (body: unknown) => unknown>;

vi.mock("../lib/api", () => ({
  api: {
    get: async (url: string, config?: { params?: Record<string, unknown> }) => {
      getCalls.push({ url, params: config?.params ?? {} });
      const handler = handlers[url];
      if (!handler) throw new Error(`unmocked GET ${url}`);
      return handler(config);
    },
    post: async (url: string, body: unknown) => {
      postCalls.push({ url, body });
      const handler = postHandlers[url];
      if (handler) return handler(body);
      return { data: {} };
    },
    patch: async () => ({ data: {} }),
  },
}));

const getFinancialPosition = vi.fn();
vi.mock("../context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({
    selected: selectedProfile,
    getFinancialPosition,
  }),
}));

vi.mock("../context/ExpenseCategoryContext", () => ({
  useExpenseCategories: () => ({ categories: [{ id: 1, name: "Inventory" }] }),
}));

// Recharts measures its container, which jsdom reports as 0×0 — the charts
// render nothing useful here and are covered by their own tests. Stubbed so
// this file is about the load path, not about SVG.
vi.mock("../components/DonutChart", () => ({ DonutChart: () => null }));
vi.mock("../components/CategoryComparisonChart", () => ({
  CategoryComparisonChart: () => null,
}));
vi.mock("../components/AskFinSightButton", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/AskFinSightButton")>()),
  AskFinSightButton: () => null,
}));
const openChat = vi.fn();
const askInNewChat = vi.fn();
vi.mock("../context/AiChatContext", () => ({
  useAiChat: () => ({ openChat, askInNewChat }),
}));

let entry = "/insights/expense-behavior";

function renderPage() {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ExpenseInsight />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  entry = "/insights/expense-behavior";
  selectedProfile = profile;
  getFinancialPosition.mockReset();
  getFinancialPosition.mockResolvedValue(financialPosition());
  openChat.mockClear();
  askInNewChat.mockClear();
  postCalls = [];
  postHandlers = {};
  getCalls = [];
  handlers = {
    "/records/months": ok({ months: ["2026-09", "2026-08"] }),
    "/insights/expense-overview": ok(detailOverview()),
    "/records/flagged": ok({ items: [], nextCursor: null }),
    "/records/flagged/count": ok({ expenses: 0, sales: 0, total: 0 }),
    "/insights/findings": ok({ items: [], nextCursor: null }),
    "/insights/recurring-patterns": ok([candidate]),
    "/insights/recurring-schedules": ok([schedule]),
  };
});

describe("ExpenseInsight resilience", () => {
  it.each([["Normal for my business", "normal"], ["Unusual for me", "unusual"]])(
    "shows the expense and a plain comparison, then saves %s only once",
    async (label, answer) => {
      const version = "a".repeat(64);
      handlers["/insights/expense-overview"] = ok({
        ...detailOverview(),
        expenseCheck: {
          id: 42, version, description: "Milk", date: "2026-01-22", amount: 500,
          detail: "None of the previous 100 expenses list Fresh Dairy.",
          method: "isolation-forest", score: 0.991, detectorVersion: "IQR",
        },
      });
      renderPage();
      const check = await screen.findByRole("region", { name: "Was this expense expected?" });
      expect(check).toHaveTextContent("Milk");
      expect(check).toHaveTextContent("Fresh Dairy");
      expect(check).not.toHaveTextContent(/forest|IQR|0\.991|score|detector/i);
      expect(screen.queryByText("All clear")).toBeNull();
      await userEvent.click(within(check).getByRole("button", { name: label }));
      expect(await screen.findByText("Answer saved. Your expense stays the same.")).toBeInTheDocument();
      expect(within(check).queryByRole("button")).toBeNull();
      expect(postCalls.filter(call => call.url === "/insights/expense-check")).toEqual([{
        url: "/insights/expense-check", body: { id: 42, version, businessProfileId: profile.id, answer },
      }]);
    },
  );

  it("distinguishes offsetting changes from the change across every category", async () => {
    const categories = [["Inventory", 3000], ["Power", -2000], ["Fuel", -800], ["Rent", -700]] as const;
    handlers["/insights/expense-overview"] = ok(detailOverview({ status: "available", data: {
      ...behavior, totals: { current: 11500, previous: 12000 },
      categoryTrends: categories.map(([categoryName, change], i) => ({
        ...behavior.categoryTrends[0]!, categoryName, categoryId: i + 1, current: 3000 + change,
        previous: 3000, direction: change > 0 ? "up" : "down", change, percentChange: change / 30,
      })),
    } }));
    renderPage();
    const region = await screen.findByRole("region", { name: "Fin’s analysis" }, { timeout: 3000 });
    expect(region).toHaveTextContent("Inventory rose by ₱3,000.00 while Power fell by ₱2,000.00.");
    expect(region).toHaveTextContent("Across all categories, spending fell by ₱500.00.");
  });
  it("sends each expense question directly to chat with the selected month", async () => {
    renderPage();
    await screen.findByText("Total expenses", undefined, {timeout: 3000});
    const analysis = within(screen.getByRole("region", { name: "Fin’s analysis" }));
    expect(analysis.getByText(/Inventory rose by/)).toHaveTextContent("₱3,000.00");
    expect(askInNewChat).not.toHaveBeenCalled();
    const questions = ["What changed most?", "Is this unusual?", "Which records matter?", "What’s included?"];
    for (const question of questions) {
      await userEvent.click(analysis.getByRole("button", { name: question }));
      expect(askInNewChat).toHaveBeenLastCalledWith("Expense Insights", question, { kind: "month", month: "2026-09" });
    }
    expect(askInNewChat).toHaveBeenCalledTimes(questions.length);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("asks where the money went for a week without a comparison", async () => {
    handlers["/insights/expense-overview"] = ok(detailOverview({ status: "available", data: {
      ...behavior, totals: { current: 12000, previous: 0 },
    } }));
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "This week" }));
    await userEvent.click(await screen.findByRole("button", { name: "Where did the money go?" }));
    expect(askInNewChat).toHaveBeenCalledWith("Expense Insights", "Where did the money go?", { kind: "week" });
  });
  it("shows no available-funds share and does not load the balance", async () => {
    renderPage();

    // First render in this file pays cold JIT: ~150ms idle, 963ms under 2x CPU load locally, >1s once in CI.
    await screen.findByText("Total expenses", undefined, { timeout: 3000 });
    expect(screen.queryByText("Share of recorded available funds")).not.toBeInTheDocument();
    expect(screen.queryByText(/recorded available funds/)).not.toBeInTheDocument();
    expect(getFinancialPosition).not.toHaveBeenCalled();
  });

  it("still renders its core content when the schedules request fails", async () => {
    handlers["/insights/recurring-schedules"] = failing();
    renderPage();

    // The KPI row and the category table — the reason the page exists.
    expect(await screen.findByText("Total expenses")).toBeInTheDocument();
    expect(screen.getByText("Category summary")).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /Inventory/ })).toBeInTheDocument();
    // And no page-level error: one dark optional endpoint is not a reason to
    // tell an owner their figures failed to load.
    expect(screen.queryByText(/status code 404/)).not.toBeInTheDocument();
    expect(screen.queryByText("Payments you asked FinSight to watch")).not.toBeInTheDocument();
    expect(screen.queryByText("Nothing scheduled yet")).not.toBeInTheDocument();
  });

  it("hides the recurring agenda entirely rather than claiming nothing is scheduled", async () => {
    handlers["/insights/recurring-schedules"] = notFound();
    renderPage();
    await screen.findByText("Total expenses");

    expect(
      screen.queryByText("Payments you asked FinSight to watch"),
    ).not.toBeInTheDocument();
    // The empty state would be a statement about the owner's business that we
    // have no evidence for — the difference between "none" and "cannot see".
    expect(screen.queryByText("Nothing scheduled yet")).not.toBeInTheDocument();
  });

  it("keeps the candidates panel working when only the schedules request fails", async () => {
    handlers["/insights/recurring-schedules"] = notFound();
    renderPage();

    // /insights/recurring-patterns is ungated and answered; the two must not
    // fail together.
    expect(await screen.findByText("Possible recurring expenses")).toBeInTheDocument();
    expect(screen.getByText("Warehouse rent")).toBeInTheDocument();
    // Confirming creates a schedule and is behind the same gate, so the button
    // is not offered rather than offered-and-broken.
    expect(
      screen.queryByRole("button", { name: /Watch this/ }),
    ).not.toBeInTheDocument();
    // Dismissing is a different, ungated endpoint and stays available.
    expect(
      screen.getByRole("button", { name: /Not recurring/ }),
    ).toBeInTheDocument();
  });

  it("previews four recurring suggestions and links to the full list only when there are more", async () => {
    handlers["/insights/recurring-patterns"] = ok(
      Array.from({ length: 6 }, (_, i) => ({
        ...candidate,
        id: 70 + i,
        description: `Suggested payment ${i + 1}`,
      })),
    );
    renderPage();
    expect(await screen.findByText("Suggested payment 4")).toBeInTheDocument();
    expect(screen.queryByText("Suggested payment 5")).not.toBeInTheDocument();
    expect(screen.getByText("Showing 4 of 6 recurring suggestions")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /See all 6\s*recurring suggestions/ })).toHaveAttribute(
      "href",
      "/insights/expense-behavior/recurring#recurring-suggestions",
    );
  });

  it("shows no See all link under one recurring suggestion", async () => {
    renderPage();
    expect(await screen.findByText("Possible recurring expenses")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /See all/ })).not.toBeInTheDocument();
  });

  it("shows the agenda and the confirm action when schedules are available", async () => {
    renderPage();
    expect(
      await screen.findByText("Payments you asked FinSight to watch"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Watch this/ }),
    ).toBeInTheDocument();
  });

  it("survives an unrelated supplementary failure the same way", async () => {
    // Not a feature flag and not a 404 — the point of the restructure is that
    // the page does not care which supplement failed or why.
    handlers["/insights/findings"] = failing();
    handlers["/records/flagged"] = failing();
    handlers["/records/flagged/count"] = failing();
    renderPage();

    expect(await screen.findByText("Total expenses")).toBeInTheDocument();
    expect(screen.queryByText("No findings to review")).not.toBeInTheDocument();
  });


  it("keeps cached schedules visible after a transient refresh failure and retries", async () => {
    renderPage();
    expect(await screen.findByText("Payments you asked FinSight to watch")).toBeInTheDocument();

    handlers["/insights/recurring-schedules"] = failing();
    await act(async () => {
      invalidateServerState({
        businessProfileId: profile.id,
        resourcePrefix: "/insights/recurring-schedules",
      });
      await Promise.resolve();
    });

    expect(
      await screen.findByText("Recurring payments couldn’t refresh."),
    ).toBeInTheDocument();
    expect(screen.getByText("Showing recently loaded schedules.")).toBeInTheDocument();
    expect(screen.getByText("Payments you asked FinSight to watch")).toBeInTheDocument();

    handlers["/insights/recurring-schedules"] = ok([
      { ...schedule, label: "Warehouse rent revised" },
    ]);
    await userEvent.click(screen.getByRole("button", { name: "Retry schedules" }));

    expect(await screen.findAllByText("Warehouse rent revised")).not.toHaveLength(0);
    await waitFor(() => {
      expect(screen.queryByText("Recurring payments couldn’t refresh.")).not.toBeInTheDocument();
    });
  });

  it("drops cached schedules when a mounted refresh confirms the feature is unavailable", async () => {
    renderPage();
    expect(await screen.findByText("Payments you asked FinSight to watch")).toBeInTheDocument();

    handlers["/insights/recurring-schedules"] = notFound();
    await act(async () => {
      invalidateServerState({
        businessProfileId: profile.id,
        resourcePrefix: "/insights/recurring-schedules",
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.queryByText("Payments you asked FinSight to watch")).not.toBeInTheDocument();
    });
    expect(screen.queryByText("Recurring payments couldn’t refresh.")).not.toBeInTheDocument();
    expect(screen.getByText("Possible recurring expenses")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Watch this/ })).not.toBeInTheDocument();
  });

  it("surfaces a recoverable error when the overview request fails", async () => {
    handlers["/insights/expense-overview"] = failing();
    renderPage();

    expect(await screen.findByText(/status code 404/)).toBeInTheDocument();
    expect(screen.queryByText("Total expenses")).not.toBeInTheDocument();

    handlers["/insights/expense-overview"] = ok(detailOverview());
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("Total expenses")).toBeInTheDocument();
    expect(screen.queryByText(/status code 404/)).not.toBeInTheDocument();
  });

  it("reports only the unavailable behavior panel and recovers on retry", async () => {
    handlers["/insights/expense-overview"] = ok(
      detailOverview(
        { status: "unavailable", data: null },
        { status: "available", data: reductionResponse() },
      ),
    );
    renderPage();

    expect(await screen.findByText("Expense insight couldn’t load")).toBeInTheDocument();
    expect(screen.getByText("The expense behavior panel is temporarily unavailable.")).toBeInTheDocument();
    expect(screen.queryByText(/Opportunities couldn’t load/)).not.toBeInTheDocument();

    handlers["/insights/expense-overview"] = ok(detailOverview());
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Total expenses")).toBeInTheDocument();
  });

  it("has no section nav, summary card or spending-over-time chart", async () => {
    renderPage();
    await screen.findByText("Total expenses");

    expect(
      screen.queryByRole("navigation", { name: "Expense insight sections" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Summary")).not.toBeInTheDocument();
    expect(screen.queryByText("Spending over time")).not.toBeInTheDocument();
    expect(screen.getByText("Category summary")).toBeInTheDocument();
  });

  it("omits resolved empty passive panels", async () => {
    renderPage();
    await screen.findByText("Total expenses");

    await waitFor(() => {
      expect(
        screen.queryByRole("heading", { name: "Reduction opportunities" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("heading", { name: "Large expense flags" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("heading", { name: "Unusual expenses" }),
      ).not.toBeInTheDocument();
      expect(screen.queryByText(/open findings? about spending patterns/)).not.toBeInTheDocument();
    });

    expect(document.getElementById("expense-review")).not.toHaveClass(
      "lg:grid-cols-2",
    );
  });




});


// jsdom does not implement <dialog>'s showModal()/close(); stub them as a browser would.
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
}

describe("ExpenseInsight period filter", () => {
  it("opens on the newest month with one scoped overview request", async () => {
    renderPage();
    await screen.findByText("Total spent");
    const periodCalls = getCalls.filter((call) => call.url === "/insights/expense-overview");
    expect(periodCalls).toHaveLength(1);
    expect(periodCalls[0]?.params).toMatchObject({
      businessProfileId: profile.id,
      period: "month",
      month: "2026-09",
      view: "detail",
    });
    expect(periodCalls[0]?.params).not.toHaveProperty("periodDays");
    expect(getCalls.some((call) => call.url === "/insights/expense-behavior")).toBe(false);
    expect(getCalls.some((call) => call.url === "/insights/reduction-opportunities")).toBe(false);
    expect(screen.getByRole("combobox", { name: "Month" })).toHaveTextContent("September 2026");
  });

  it("offers This week and Month without an All time entry point", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Total spent");
    expect(screen.getByRole("button", { name: "This week" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Month" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All time" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "This week" }));
    await waitFor(() => {
      expect(getCalls.filter((call) => call.url === "/insights/expense-overview").at(-1)!.params).toMatchObject({
        period: "week",
        view: "detail",
      });
    });
  });

  it("defaults to its own recorded month without replacing another page's All time choice", async () => {
    window.sessionStorage.setItem(
      "finsight.reportingPeriod.1",
      JSON.stringify({ kind: "all" }),
    );

    renderPage();
    await screen.findByText("Total spent");

    const periodCalls = getCalls.filter((call) => call.url === "/insights/expense-overview");
    expect(periodCalls).toHaveLength(1);
    expect(periodCalls[0]?.params).toMatchObject({
      period: "month",
      month: "2026-09",
      view: "detail",
    });
    expect(screen.getByRole("combobox", { name: "Month" })).toHaveTextContent("September 2026");
    expect(screen.queryByRole("button", { name: "All time" })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(JSON.parse(window.sessionStorage.getItem("finsight.reportingPeriod.1")!)).toEqual({
        kind: "all",
      });
    });
  });

  it("does not offer All time from the no-expenses state", async () => {
    setOverview({
      ...behavior,
      totals: { current: 0, previous: 0 },
      dailyTotals: [],
      categoryTrends: [],
      latestExpenseDate: "2026-08-15T00:00:00.000Z",
    });

    renderPage();
    expect(await screen.findByText("No expenses in September 2026")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show all time" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All time" })).not.toBeInTheDocument();
  });

  it("still loads a selected month after switching away from This week", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Total spent");

    await user.click(screen.getByRole("button", { name: "This week" }));
    await waitFor(() => {
      expect(getCalls.filter((call) => call.url === "/insights/expense-overview").at(-1)!.params).toMatchObject({
        period: "week",
      });
    });
    await user.click(screen.getByRole("combobox", { name: "Month" }));
    await user.click(screen.getByRole("option", { name: "August 2026" }));
    await waitFor(() => {
      expect(getCalls.filter((call) => call.url === "/insights/expense-overview").at(-1)!.params).toMatchObject({
        period: "month",
        month: "2026-08",
        view: "detail",
      });
    });
  });

  it("never paints a late month response after switching to This week", async () => {
    const user = userEvent.setup();
    let releaseMonth!: (value: unknown) => void;
    const monthRequest = new Promise((resolve) => {
      releaseMonth = resolve;
    });
    const weekBehavior: ExpenseBehavior = {
      ...behavior,
      categoryTrends: [{
        ...behavior.categoryTrends[0],
        categoryName: "This-week travel",
        current: 2_000,
        previous: 1_000,
      }],
    };
    handlers["/insights/expense-overview"] = (config) =>
      config?.params?.period === "week"
        ? { data: detailOverview(
            { status: "available", data: weekBehavior },
            { status: "available", data: reductionResponse({ opportunities: [] }) },
          ) }
        : monthRequest;

    renderPage();
    await user.click(screen.getByRole("button", { name: "This week" }));
    expect(await screen.findAllByText("This-week travel")).not.toHaveLength(0);

    await act(async () => {
      releaseMonth({ data: detailOverview() });
      await monthRequest;
    });
    expect(screen.queryByText("Inventory")).not.toBeInTheDocument();
    expect(screen.getAllByText("This-week travel").length).toBeGreaterThan(0);
  });
});

describe("ExpenseInsight long-data previews", () => {
  function highVolumeBehavior(): ExpenseBehavior {
    return {
      ...behavior,
      totals: { current: 12_000, previous: 9_000 },
      categoryTrends: Array.from({ length: 12 }, (_, index) => ({
        ...behavior.categoryTrends[0],
        categoryId: index + 1,
        categoryName: `Category ${index + 1}`,
        current: 1_000,
        previous: 750,
        change: 250,
        recordCount: 4,
      })),
      unusualExpenses: Array.from({ length: 13 }, (_, index) => ({
        id: index + 1,
        description: `Unusual purchase ${index + 1}`,
        amount: 900,
        date: "2026-09-20T00:00:00.000Z",
        categoryId: 1,
        categoryName: "Category 1",
        zScore: 3,
        categoryMean: 300,
        categoryStdDev: 200,
      })),
    };
  }

  function panel(title: string) {
    return screen.getByRole("heading", { name: title }).parentElement!.parentElement!.parentElement!;
  }

  it("limits categories while retaining totals for every category and allows full inspection", async () => {
    const user = userEvent.setup();
    setOverview(highVolumeBehavior());
    renderPage();
    await screen.findByRole("heading", { name: "Category summary" });
    const summary = within(panel("Category summary"));
    expect(summary.queryByText("Category 7")).not.toBeInTheDocument();
    const totalRow = summary.getByRole("row", { name: /^Total / });
    expect(within(totalRow).getByText("₱12,000.00")).toBeInTheDocument();
    expect(within(totalRow).getByText("48")).toBeInTheDocument();
    expect(summary.getByText("Showing 6 of 12 categories")).toBeInTheDocument();
    await user.click(summary.getByRole("button", { name: "Show all 12 categories" }));
    expect(summary.getAllByText("Category 12").length).toBeGreaterThan(0);
    expect(within(totalRow).getByText("₱12,000.00")).toBeInTheDocument();
    await user.click(summary.getByRole("button", { name: "Show less" }));
    expect(summary.queryByText("Category 7")).not.toBeInTheDocument();
  });




});

it('binds the expense-insight view to its own reporting period scope', () => {
  const wrapper = ExpenseInsight();
  expect(wrapper.props.scope).toBe('expense-insight');
  expect(typeof wrapper.props.children.type).toBe('function');
});

describe("ExpenseInsight opening on the navigation's warm-up", () => {
  afterEach(() => endServerStateSession());

  it("reads the overview the nav link started, instead of asking again", async () => {
    beginServerStateSession(17);
    const warmed = routeDataRequests("/insights/expense-behavior", profile.id, ["2026-09", "2026-08"], "ready");
    expect(warmed.map((request) => request.url)).toEqual(["/insights/expense-overview"]);
    await Promise.all(warmed.map((request) => cachedApiGet(request.url, { params: request.params }, request.scope)));

    renderPage();

    await screen.findByText("Total expenses", undefined, { timeout: 10_000 });
    await waitFor(() => expect(getCalls.some((call) => call.url === "/records/flagged/count")).toBe(true));
    // A key that differed in any field would have sent a second overview here.
    expect(getCalls.filter((call) => call.url === "/insights/expense-overview")).toHaveLength(1);
  }, 20_000);

  it("waits for the month list before guessing a month", () => {
    expect(routeDataRequests("/insights/expense-behavior", profile.id, [], "loading")).toEqual([]);
  });

  it("keeps open findings out of the expense overview", async () => {
    const findingsList = Array.from({ length: 7 }, (_, i) => ({
      id: 100 + i,
      expenseRecordId: 200 + i,
      type: "AMOUNT_OUTLIER",
      severity: "MEDIUM",
      score: 2,
      title: `Finding number ${i + 1}`,
      reasons: ["Higher than usual"],
      status: "OPEN",
      detectedAt: "2026-01-20T00:00:00.000Z",
    })) as AnomalyFinding[];
    handlers["/insights/findings"] = ok({ items: findingsList, nextCursor: null });
    renderPage();

    expect(await screen.findByText("Total expenses")).toBeInTheDocument();
    await waitFor(() => expect(getCalls.some(({ url }) => url === "/insights/findings")).toBe(true));
    expect(screen.queryByText(/7 open findings about spending patterns/)).not.toBeInTheDocument();
    expect(screen.queryByText("Finding number 1")).not.toBeInTheDocument();
    expect(screen.queryByText("All clear")).not.toBeInTheDocument();
  });
  it("keeps the overview visible without restoring removed cards after a refresh fails", async () => {
    renderPage();
    await screen.findByText("Total expenses");
    await waitFor(() => {
      expect(
        screen.queryByRole("heading", { name: "Reduction opportunities" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("heading", { name: "Unusual expenses" }),
      ).not.toBeInTheDocument();
    });

    handlers["/insights/expense-overview"] = failing();
    await act(async () => {
      invalidateServerState({
        businessProfileId: profile.id,
        resourcePrefix: "/insights/expense-overview",
      });
      await Promise.resolve();
    });

    expect(
      await screen.findByText("Expense insight couldn’t refresh"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Reduction opportunities" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Unusual expenses" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Total expenses")).toBeInTheDocument();
  });
  it("omits review links and cards even when review data exists", async () => {
    const finding = {
      id: 62,
      expenseRecordId: 61,
      type: "AMOUNT_OUTLIER",
      severity: "HIGH",
      score: 3.4,
      title: "Compressor cost is higher than usual",
      reasons: ["Higher than recent equipment expenses"],
      status: "OPEN",
      detectedAt: "2026-01-21T00:00:00.000Z",
    } as AnomalyFinding;
    setOverview({
      ...behavior,
      unusualExpenses: [
        {
          id: 63,
          description: "Rush inventory delivery",
          amount: 6_000,
          date: "2026-01-22T00:00:00.000Z",
          categoryId: 1,
          categoryName: "Inventory",
          zScore: 3.1,
          categoryMean: 1_500,
          categoryStdDev: 900,
        },
      ],
    }, reductionResponse());
    handlers["/records/flagged/count"] = ok({
      expenses: 1,
      sales: 0,
      total: 1,
    });
    handlers["/insights/findings"] = ok({
      items: [finding],
      nextCursor: null,
    });

    renderPage();

    expect(await screen.findByText("Total expenses")).toBeInTheDocument();
    await waitFor(() => expect(getCalls.some(({ url }) => url === "/insights/findings")).toBe(true));
    // The summary card that listed these counts was removed (2026-12-17).
    expect(screen.queryByText(/large expense flagged/)).not.toBeInTheDocument();
    expect(screen.queryByText(/unusual for its category/)).not.toBeInTheDocument();
    for (const title of ["Reduction opportunities", "Large expense flags", "Unusual expenses"]) {
      expect(screen.queryByRole("heading", { name: title })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole("link", { name: "Opportunities" })).not.toBeInTheDocument();
    expect(screen.queryByText(/open findings? about spending patterns/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Go to Needs review" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Review flagged expenses" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "View unusual expenses" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Review" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Review below/)).not.toBeInTheDocument();
    expect(document.getElementById("expense-review")).toBeNull();
    expect(getCalls.some(({ url }) => url === "/records/flagged")).toBe(false);
  });
  it("shows a stale count without restoring the large expense flags card", async () => {
    renderPage();
    await screen.findByText("Total expenses");
    await waitFor(() => {
      expect(
        screen.queryByRole("heading", { name: "Large expense flags" }),
      ).not.toBeInTheDocument();
    });

    handlers["/records/flagged/count"] = failing();
    handlers["/insights/findings"] = failing();
    await act(async () => {
      invalidateServerState({
        businessProfileId: profile.id,
        tags: ["records", "insights-findings"],
      });
      await Promise.resolve();
    });

    expect(
      await screen.findByText(/Showing recently loaded flagged expense counts/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Large expense flags" }),
    ).not.toBeInTheDocument();
  });
});
