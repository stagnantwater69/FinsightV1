// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { BudgetTargetPage } from "./BudgetTargetPage";
import { routeDataRequests } from "../lib/routeDataRequests";
import { cachedApiGet } from "../lib/serverStateApi";
import { beginServerStateSession, endServerStateSession } from "../lib/serverStateCache";
import type { BudgetTarget } from "../lib/types";

const openChat = vi.fn();
const put = vi.fn();
let gets = 0;
let current: BudgetTarget;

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
    { kind: "variable_over", categoryId: 2, amount: 900, message: "Ingredients is ₱900 over budget (29% above your 3-month average). Hold off on it for the 21 days left." },
  ],
};

vi.mock("../lib/api", () => ({
  api: {
    get: async (url: string) => {
      if (url === "/insights/budget") {
        gets += 1;
        return { data: current };
      }
      throw new Error(`unmocked GET ${url}`);
    },
    put: (...args: unknown[]) => put(...args),
  },
}));
vi.mock("../context/BusinessProfileContext", () => ({ useBusinessProfiles: () => ({ selected: { id: 7, name: "Shop" } }) }));
vi.mock("../context/AiChatContext", () => ({ useAiChat: () => ({ openChat }) }));

function renderPage() {
  return render(<MemoryRouter><BudgetTargetPage /></MemoryRouter>);
}

beforeEach(() => {
  current = budget;
  gets = 0;
  put.mockReset();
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
    expect(screen.getByText(/Hold off on it for the 21 days left/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See Ingredients records" })).toHaveAttribute("href", "/records?type=expense&categoryId=2");
  });

  it("asks FinSight about the category that is over", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Ask how to cut Ingredients" }));
    expect(openChat).toHaveBeenCalledWith("Budget Target", "How can I cut my Ingredients spending this month?", undefined, undefined, undefined);
  });

  it("never asks the owner to set cost types, and offers no cut prompt for a fixed cost", async () => {
    current = {
      ...budget,
      categories: [budget.categories[0]!, { ...budget.categories[1]!, costBehavior: "FIXED", remaining: 2100 }],
    };
    const user = userEvent.setup();
    renderPage();
    expect((await screen.findAllByText("Ingredients")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: "Set category cost types" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ask how to cut Ingredients" })).toBeNull();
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
  });

  it("saves next month's suggestion with one button", async () => {
    put.mockResolvedValue({ data: budget });
    renderPage();
    expect(await screen.findByText("Estimate")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Use for January" }));
    expect(put).toHaveBeenCalledWith("/business-profiles/7/budgets/2027-01", {
      categories: [{ categoryId: 1, amount: 8000 }, { categoryId: 2, amount: 3100 }],
    });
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
    expect(screen.getByText("Not set")).not.toBeVisible();
  });

  it("says how much a day is left for everyday costs, leaving fixed bills out", async () => {
    current = {
      ...budget,
      categories: [budget.categories[0]!, { ...budget.categories[1]!, spent: 1000, remaining: 2100, projected: 3100, status: "on_track" }],
    };
    renderPage();
    // ₱2,100 left on Ingredients over 21 days; Rent is a fixed bill and adds nothing.
    expect(await screen.findByText(/a day on everyday costs, bills left out/)).toHaveTextContent("About ₱100.00 a day");
    const ingredients = screen.getByRole("heading", { name: "Ingredients" }).closest("li")!;
    expect(ingredients).toHaveTextContent("₱100.00 a day");
    expect(screen.getByRole("heading", { name: "Rent" }).closest("li")).not.toHaveTextContent("a day");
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
