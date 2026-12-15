// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { BudgetTargetPage } from "./BudgetTargetPage";
import { routeDataRequests } from "../lib/routeDataRequests";
import { cachedApiGet } from "../lib/serverStateApi";
import { beginServerStateSession, endServerStateSession } from "../lib/serverStateCache";
import type { BudgetTarget } from "../lib/types";

const openChat = vi.fn();
const put = vi.fn();
const post = vi.fn();
const details = vi.fn();
let gets = 0;
let current: BudgetTarget;
let profileId = 7;

const allowance: NonNullable<BudgetTarget["availability"]> = {
  asOf: "2026-12-10", status: "ready", dayBasis: "operating", daysRemaining: 10,
  billCoverage: "included", protectedAmount: 8000, billsTotal: 8000,
  dailyAmount: 400, available: 4000, shortfall: 0,
  bills: [{ scheduleId: 5, categoryId: 1, dueDate: "2026-12-15", amount: 8000, label: "Shop rent", needsReview: false }],
  protectedByCategory: [{ categoryId: 1, amount: 8000 }],
};

const budget: BudgetTarget = {
  month: "2026-12",
  asOf: "2026-12-10",
  daysElapsed: 10,
  daysInMonth: 31,
  basis: { months: ["2026-11", "2026-10", "2026-09"], avgSales: 50000, capped: false },
  total: { budget: 11100, recommended: 11100, spent: 12000, remaining: -900, projected: 20000, status: "over" },
  categories: [
    { categoryId: 1, name: "Rent", costBehavior: "FIXED", recommended: 8000, budget: 8000, overridden: false, spent: 8000, remaining: 0, projected: 8000, status: "on_track" },
    { categoryId: 2, name: "Ingredients", costBehavior: "VARIABLE", recommended: 3100, budget: 3100, overridden: false, spent: 4000, remaining: -900, projected: 12400, status: "over" },
  ],
  nextMonth: {
    month: "2027-01",
    estimate: true,
    basis: { months: ["2026-12", "2026-11", "2026-10"], avgSales: 50000, capped: false },
    total: 11100,
    categories: [
      { categoryId: 1, name: "Rent", recommended: 8000, budget: 8000, overridden: false },
      { categoryId: 2, name: "Ingredients", recommended: 3100, budget: 3100, overridden: false },
    ],
  },
  advice: [
    { kind: "variable_over", categoryId: 2, amount: 900, message: "Ingredients is ₱900 over budget (29% above your 3-month average)." },
  ],
};

vi.mock("../lib/api", () => ({
  api: {
    get: async (url: string, config: unknown) => {
      if (url === "/insights/budget") {
        gets += 1;
        return { data: current };
      }
      return details(url, config);
    },
    put: (...args: unknown[]) => put(...args),
    post: (...args: unknown[]) => post(...args),
  },
}));
vi.mock("../context/BusinessProfileContext", () => ({ useBusinessProfiles: () => ({ selected: { id: profileId, name: "Shop" } }) }));
vi.mock("../context/AiChatContext", () => ({ useAiChat: () => ({ openChat }) }));

function renderPage() {
  return render(<MemoryRouter><BudgetTargetPage /></MemoryRouter>);
}

beforeEach(() => {
  current = budget;
  profileId = 7;
  gets = 0;
  put.mockReset();
  post.mockReset();
  details.mockReset();
  openChat.mockReset();
  beginServerStateSession(17);
});
afterEach(() => endServerStateSession());

describe("Budget target page", () => {
  it("shows the status, what is left, each category and the advice", async () => {
    renderPage();
    expect(await screen.findByText("over budget")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Over budget" })).toBeInTheDocument();
    expect(screen.getByText("21 days left")).toBeInTheDocument();
    expect(within(screen.getByRole("heading", { name: "Ingredients" }).closest("li")!).getByText("₱900.00 over")).toBeInTheDocument();
    expect(screen.getByText(/Based on 3 months/)).toBeInTheDocument();
    const ingredients = screen.getByRole("heading", { name: "Ingredients" }).closest("li")!;
    expect(within(ingredients).getByText("Over budget")).toBeInTheDocument();
    expect(screen.getByText(/Ingredients is ₱900 over budget/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See Ingredients records" })).toHaveAttribute("href", "/records?type=expense&categoryId=2&dateFrom=2026-12-01&dateTo=2026-12-10");
  });

  it("asks FinSight about the category that is over", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Ask FinSight about Ingredients spending" }));
    expect(openChat).toHaveBeenCalledWith("Budget Target", "What does my Ingredients spending look like this month?", undefined, undefined, undefined);
  });

  it("never asks the owner to set cost types, and offers no category prompt for a fixed cost", async () => {
    current = {
      ...budget,
      categories: [budget.categories[0]!, { ...budget.categories[1]!, costBehavior: "FIXED", remaining: 2100 }],
    };
    const user = userEvent.setup();
    renderPage();
    expect((await screen.findAllByText("Ingredients")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: "Set category cost types" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ask FinSight about Ingredients spending" })).toBeNull();
    expect(screen.queryByText(/a day on everyday costs/)).toBeNull();
    await user.click(screen.getAllByRole("button", { name: "Ask FinSight" })[0]!);
    expect(openChat).toHaveBeenCalledWith("Budget Target", "How is my budget looking this month?", undefined, undefined, undefined);
  });

  it("saves an edited category amount for this month", async () => {
    put.mockResolvedValue({ data: { ...budget, categories: [budget.categories[0], { ...budget.categories[1]!, budget: 4500, overridden: true }] } });
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Edit Ingredients budget" }));
    const input = screen.getByLabelText("Ingredients budget");
    await userEvent.clear(input);
    await userEvent.type(input, "4500");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(put).toHaveBeenCalledWith("/business-profiles/7/budgets/2026-12", { categories: [{ categoryId: 2, amount: 4500 }] });
    expect(await screen.findByText(/your amount/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit Ingredients budget" })).toHaveFocus();
  });

  it("returns focus after cancelling an explicit zero limit", async () => {
    current = { ...budget, categories: [{ ...budget.categories[1]!, budget: 0, overridden: true }] };
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Edit Ingredients budget" }));
    expect(screen.getByLabelText("Ingredients budget")).toHaveValue(0);
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Edit Ingredients budget" })).toHaveFocus();
  });

  it("keeps a conflicting edit visible after reloading the newer revision", async () => {
    current = { ...budget, revision: 1 };
    put.mockRejectedValue({ isAxiosError: true, response: { status: 409, data: { error: "Budget changed" } } });
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Edit Ingredients budget" }));
    current = { ...budget, revision: 2 };
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/budget changed/i);
    expect(put).toHaveBeenCalledTimes(1);
    expect(gets).toBe(2);
  });

  it("limits a transfer to the amount left after bills, including centavos", async () => {
    current = { ...budget, availability: { ...allowance, protectedByCategory: [{ categoryId: 1, amount: 1000.25 }] },
      categories: [{ ...budget.categories[0]!, costBehavior: "VARIABLE", spent: 2000, remaining: 6000 }, budget.categories[1]!] };
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Move budget" }));
    await userEvent.selectOptions(screen.getByLabelText("From category"), "1");
    await userEvent.selectOptions(screen.getByLabelText("To category"), "2");
    const input = screen.getByLabelText("Amount to move");
    expect(input).toHaveAccessibleDescription(/4,999.75/);
    await userEvent.type(input, "4999.76");
    await userEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    expect(post).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Move budget" })).toHaveFocus();
  });

  it("saves next month's suggestion with one button", async () => {
    put.mockResolvedValue({ data: budget });
    // A category with no recommendation stays unbudgeted instead of getting a ₱0 limit.
    current = { ...budget, nextMonth: { ...budget.nextMonth, categories: [...budget.nextMonth.categories,
      { categoryId: 3, name: "Packaging", recommended: 0, budget: 0, overridden: false }] } };
    renderPage();
    expect(await screen.findByText("Estimate")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Use for January" }));
    expect(put).toHaveBeenCalledWith("/business-profiles/7/budgets/2027-01", {
      categories: [{ categoryId: 1, amount: 8000 }, { categoryId: 2, amount: 3100 }],
    });
  });

  it("keeps the selected budget visible if a previous business finishes saving", async () => {
    let complete!: (response: { data: BudgetTarget }) => void;
    put.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    const { rerender } = renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Edit Ingredients budget" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    profileId = 9;
    current = { ...budget, categories: [{ ...budget.categories[1]!, name: "Spare parts" }] };
    rerender(<MemoryRouter><BudgetTargetPage /></MemoryRouter>);
    expect(await screen.findByRole("heading", { name: "Spare parts" })).toBeVisible();
    await act(async () => complete({ data: budget }));
    expect(screen.getByRole("heading", { name: "Spare parts" })).toBeVisible();
  });

  it("shows a fixed bill paid in full, and spending that has no budget yet", async () => {
    current = {
      ...budget,
      categories: [
        budget.categories[0]!,
        { categoryId: 3, name: "Packaging", costBehavior: "VARIABLE", recommended: 0, budget: 0, overridden: false, spent: 650, remaining: -650, projected: 2015, status: "no_budget" },
      ],
    };
    renderPage();
    const rent = (await screen.findByRole("heading", { name: "Rent" })).closest("li")!;
    expect(within(rent).getByText("Paid")).toBeInTheDocument();
    const packaging = screen.getByRole("heading", { name: "Packaging" }).closest("li")!;
    expect(within(packaging).getByText("₱650.00 spent")).toBeInTheDocument();
    expect(within(packaging).getByText("No budget yet. Use the pencil to set one.")).toBeInTheDocument();
    expect(within(packaging).queryByText(/over/)).not.toBeInTheDocument();
    await userEvent.click(within(packaging).getByRole("button", { name: "Edit Packaging budget" }));
    expect(screen.getByLabelText("Packaging budget")).toHaveValue(null);
  });

  it("lists categories that are over before the ones on track", async () => {
    renderPage();
    const names = (await screen.findAllByRole("heading", { level: 3 })).map((h) => h.textContent);
    expect(names).toEqual(["Ingredients", "Rent"]);
  });

  it("folds categories with nothing spent behind one line, and counts each status", async () => {
    current = {
      ...budget,
      categories: [
        { ...budget.categories[0]!, spent: 0, remaining: 8000, projected: 8000 },
        budget.categories[1]!,
        { categoryId: 3, name: "Snacks", costBehavior: "VARIABLE", recommended: 0, budget: 0, overridden: false, spent: 0, remaining: 0, projected: 0, status: "no_budget" },
      ],
    };
    renderPage();
    const counts = await screen.findByRole("list", { name: "Categories by status" });
    expect(counts).toHaveTextContent("1 category over");
    expect(counts).toHaveTextContent("1 category on track");
    expect(screen.getByText("Not spent yet", { selector: "summary span" }).closest("details")).not.toHaveAttribute("open");
    expect(screen.getByText("No budget", { selector: "summary span" }).closest("details")).not.toHaveAttribute("open");
    expect(screen.getByLabelText("Set limit for Snacks")).not.toBeVisible();
  });

  it("says how much a day is left for everyday costs, leaving fixed bills out", async () => {
    current = {
      ...budget,
      total: { ...budget.total, spent: 9000, remaining: 2100, projected: 11100, status: "on_track" },
      availability: { ...allowance, dayBasis: "calendar", daysRemaining: 21, available: 2100, dailyAmount: 100,
        protectedAmount: 0, billsTotal: 0, bills: [], protectedByCategory: [] },
      categories: [budget.categories[0]!, { ...budget.categories[1]!, spent: 1000, remaining: 2100, projected: 3100, status: "on_track" }],
    };
    renderPage();
    // ₱2,100 left on Ingredients over 21 days; Rent is a fixed bill and adds nothing.
    expect(await screen.findByText(/per calendar day/)).toHaveTextContent("₱100.00 per calendar day");
    const ingredients = screen.getByRole("heading", { name: "Ingredients" }).closest("li")!;
    expect(ingredients).toHaveTextContent("₱100.00 a day");
    expect(screen.getByRole("heading", { name: "Rent" }).closest("li")).not.toHaveTextContent("a day");
  });

  it("uses the net operating-day allowance, including the effect of an overrun", async () => {
    current = {
      ...budget, availability: allowance,
      total: { ...budget.total, budget: 18000, spent: 6000, remaining: 12000, status: "on_track" },
      categories: [
        { ...budget.categories[0]!, spent: 0, remaining: 8000 },
        { ...budget.categories[1]!, budget: 8000, spent: 2000, remaining: 6000, status: "on_track" },
        { ...budget.categories[1]!, categoryId: 3, name: "Packaging", budget: 2000, spent: 4000, remaining: -2000 },
      ],
    };
    renderPage();
    const daily = await screen.findAllByText(/per open day/);
    expect(daily[0]).toHaveTextContent("₱400.00 per open day");
    // Ingredients has ₱600 a day left, capped at the business-wide ₱400 (same rule as mobile).
    const ingredients = screen.getByRole("heading", { name: "Ingredients" }).closest("li")!;
    expect(within(ingredients).getByText(/per open day/)).toHaveTextContent("₱400.00 per open day");
    expect(screen.getByText("10 open days left")).toBeVisible();
    await userEvent.click(screen.getByText("See breakdown"));
    expect(screen.getByText("Shop rent")).toHaveAttribute("href", "/records?type=expense&categoryId=1&dateFrom=2026-12-01&dateTo=2026-12-10");
    expect(screen.getByText("Budget remaining").parentElement).toHaveTextContent("₱12,000.00");
  });

  it("withholds the daily amount when a bill needs review", async () => {
    current = { ...budget, availability: { ...allowance, status: "review", billCoverage: "review",
      dailyAmount: null, available: null, shortfall: null, bills: allowance.bills.map(b => ({ ...b, needsReview: true })) } };
    renderPage();
    expect(await screen.findByRole("link", { name: "Review bills" })).toHaveAttribute("href", "/insights/expense-behavior/recurring");
    expect(screen.queryByText(/per open day/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Move budget" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Set a goal" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit Ingredients budget" })).toBeEnabled();
  });

  it("previews a transfer and sends the approved plan with its revision only on confirmation", async () => {
    const user = userEvent.setup();
    current = { ...budget, revision: 3, availability: { ...allowance, protectedByCategory: [], protectedAmount: 0, billsTotal: 0, bills: [] }, categories: [
      { ...budget.categories[0]!, name: "Marketing", costBehavior: "VARIABLE", spent: 2000, remaining: 6000 }, budget.categories[1]!,
    ] };
    const categories = [{ categoryId: 1, amount: 7000 }, { categoryId: 2, amount: 4100 }];
    post.mockResolvedValue({ data: { month: budget.month, revision: 3, feasible: true, total: 11100, minimum: 6000, categories } });
    put.mockResolvedValue({ data: { ...current, revision: 4 } });
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Move budget" }));
    await user.selectOptions(screen.getByLabelText("From category"), "1");
    await user.selectOptions(screen.getByLabelText("To category"), "2");
    await user.type(screen.getByLabelText("Amount to move"), "1000");
    await user.click(screen.getByRole("button", { name: "Preview changes" }));
    const plan = { kind: "transfer", fromCategoryId: 1, toCategoryId: 2, amount: 1000 };
    expect(post).toHaveBeenCalledWith("/insights/budget/preview", { businessProfileId: 7, plan });
    expect(put).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Confirm transfer" }));
    expect(put).toHaveBeenCalledWith("/business-profiles/7/budgets/2026-12",
      expect.objectContaining({ categories, plan, expectedRevision: 3, requestId: expect.any(String) }));
  });

  it("fills in a suggested transfer without saving or previewing it automatically", async () => {
    current = { ...budget, revision: 1, suggestedTransfer: { fromCategoryId: 1, toCategoryId: 2, amount: 900 },
      categories: [{ ...budget.categories[0]!, name: "Marketing", costBehavior: "VARIABLE", spent: 2000, remaining: 6000 }, budget.categories[1]!],
    };
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Move budget" }));
    await userEvent.click(screen.getByRole("button", { name: "Use suggestion" }));
    expect(screen.getByLabelText("From category")).toHaveValue("1");
    expect(screen.getByLabelText("To category")).toHaveValue("2");
    expect(screen.getByLabelText("Amount to move")).toHaveValue(900);
    expect(post).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("shows why a goal below the protected minimum cannot be applied", async () => {
    post.mockResolvedValue({ data: { month: budget.month, revision: 3, feasible: false, total: 8000, minimum: 12000, categories: [] } });
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Set a goal" }));
    expect(screen.queryByText(/Reduce spending by a percentage/i)).toBeNull();
    await userEvent.type(screen.getByLabelText("Monthly limit"), "8000");
    await userEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    expect(await screen.findByText(/The minimum budget/)).toHaveTextContent("Increase your target by ₱4,000.00");
    expect(screen.queryByRole("button", { name: "Apply goal" })).not.toBeInTheDocument();
    expect(put).not.toHaveBeenCalled();
  });

  it("loads the trend on demand and exposes the daily numbers without hover", async () => {
    details.mockResolvedValue({ data: { month: budget.month, categories: [],
      months: [{ month: budget.month, original: 10000, revised: 11100, actual: 12000, source: "approved", revision: 2 }],
      days: [{ date: "2026-12-01", planned: 350, actual: 700, forecast: null }] } });
    renderPage();
    const button = await screen.findByRole("button", { name: "Trend and history" });
    expect(details).not.toHaveBeenCalled();
    await userEvent.click(button);
    await userEvent.click(await screen.findByText("Daily totals"));
    expect(details).toHaveBeenCalledWith("/insights/budget/history", expect.objectContaining({ params: expect.objectContaining({ businessProfileId: 7 }) }));
    expect(screen.getByRole("table", { name: "Daily totals" })).toHaveTextContent("₱700.00");
    expect(screen.getByRole("table", { name: "Monthly comparison" })).toHaveTextContent("₱900.00 over");
    expect(screen.getByRole("table", { name: "Monthly comparison" })).toHaveTextContent("₱2,000.00 over");
  });

  it("changes alert settings for this business only", async () => {
    const preferences = { thresholds: [], forecast: false, bills: false, categories: false };
    details.mockResolvedValue({ data: preferences });
    put.mockResolvedValue({ data: { ...preferences, thresholds: [90] } });
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Budget alerts" }));
    await userEvent.click(await screen.findByRole("checkbox", { name: "90%" }));
    await userEvent.click(screen.getByRole("button", { name: "Save alerts" }));
    expect(put).toHaveBeenCalledWith("/insights/budget/alerts", { businessProfileId: 7, preferences: { ...preferences, thresholds: [90] } });
  });

  it("shows a shortfall when planned bills exceed the unspent budget", async () => {
    current = { ...budget,
      total: { ...budget.total, budget: 18000, spent: 12000, remaining: 6000, projected: 17000, status: "on_track" },
      availability: { ...allowance, available: 0, shortfall: 2000, dailyAmount: 0 },
    };
    renderPage();
    expect(await screen.findByRole("heading", { name: "Budget shortfall" })).toBeVisible();
    expect(screen.getByText("short of planned costs").parentElement).toHaveTextContent("₱2,000.00");
  });

  it("keeps retry available before the first budget", async () => {
    current = { ...budget, availability: { ...allowance, status: "unavailable", billCoverage: "unavailable",
      available: null, dailyAmount: null, shortfall: null },
      total: { ...budget.total, budget: 0, recommended: 0, spent: 0, remaining: 0, status: "no_budget" } };
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(gets).toBe(2);
  });

  it("asks for a budget when there are no past months", async () => {
    current = {
      ...budget,
      basis: { months: [], avgSales: 0, capped: false },
      total: { budget: 0, recommended: 0, spent: 0, remaining: 0, projected: 0, status: "no_budget" },
      categories: budget.categories.map((c) => ({ ...c, recommended: 0, budget: 0, spent: 0, remaining: 0, projected: 0, status: "no_budget" as const })),
      advice: [],
    };
    renderPage();
    expect(await screen.findByText(/No finished months to average yet/)).toBeInTheDocument();
    const edit = screen.getByRole("button", { name: "Set limit for Ingredients" });
    expect(edit).toBeVisible();
    await userEvent.click(edit);
    expect(screen.getByLabelText("Ingredients budget")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Set a goal" }));
    expect(screen.getByLabelText("Monthly limit")).toBeVisible();
    expect(screen.queryByRole("option", { name: "Set aside an amount" })).toBeNull();
  });

  it("reads the budget the nav link warmed, instead of asking again", async () => {
    const warmed = routeDataRequests("/insights/budget", 7, [], "error");
    expect(warmed.map((r) => r.url)).toEqual(["/insights/budget"]);
    await Promise.all(warmed.map((r) => cachedApiGet(r.url, { params: r.params }, r.scope)));
    renderPage();
    await screen.findByText(/Based on 3 months/);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(gets).toBe(1);
  });
});
