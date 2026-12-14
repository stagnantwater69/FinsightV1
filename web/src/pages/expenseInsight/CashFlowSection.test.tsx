// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { CashflowPoint, RecurringSchedule } from "../../lib/types";
import { cashFlowSummary } from "../../lib/cashFlowSummary";
import { CashFlowSection } from "./CashFlowSection";

const feeds = vi.hoisted(() => ({
  cashflow: { state: { status: "ready", data: null as unknown }, reload: vi.fn() },
  upcoming: { state: { status: "ready", data: [] as unknown }, reload: vi.fn() },
  calls: [] as unknown[][],
}));

vi.mock("../dashboard/useDashboardFeeds", () => ({
  useCashflow: (...args: unknown[]) => { feeds.calls.push(args); return feeds.cashflow; },
  useUpcomingExpenses: () => feeds.upcoming,
}));
vi.mock("../dashboard/CashflowChart", () => ({ CashflowChart: () => <div data-testid="chart" /> }));

const daily = (balances: (number | null)[], sales: number[], expenses: number[]): CashflowPoint[] =>
  balances.map((balance, i) => ({ date: `2026-12-0${i + 1}`, sales: sales[i]!, expenses: expenses[i]!, balance }));

describe("cashFlowSummary", () => {
  it("states what was kept and skips balances before the opening balance", () => {
    const s = cashFlowSummary(daily([null, 1000, 1500], [0, 1000, 1000], [0, 500, 500]), "daily", "2026-12-03");
    expect(s).toMatchObject({ totalIn: 2000, totalOut: 1000, net: 1000, keptPercent: 50, daysLeft: null });
    expect(s.balance).toEqual({ first: 1000, firstDate: "2026-12-02", last: 1500 });
  });

  it("counts days of cash left only while cash is shrinking", () => {
    // 700 more went out than came in over 7 days: 100 a day, so 1,050 lasts 10 days.
    const points = daily([1650, 1550, 1450, 1350, 1250, 1150, 1050], Array(7).fill(0), Array(7).fill(100));
    const s = cashFlowSummary(points, "daily", "2026-12-07");
    expect(s.net).toBe(-700);
    expect(s.keptPercent).toBeNull();
    expect(s.daysLeft).toBe(10);
  });

  it("measures a monthly window from its first month to today", () => {
    const points: CashflowPoint[] = [
      { date: "2026-11", sales: 0, expenses: 3000, balance: 9000 },
      { date: "2026-12", sales: 0, expenses: 3000, balance: 6000 },
    ];
    // 6,000 out over 30 + 15 = 45 days -> 133.33 a day; 6,000 lasts 45 days.
    expect(cashFlowSummary(points, "monthly", "2026-12-15").daysLeft).toBe(45);
  });
});

describe("CashFlowSection", () => {
  it("asks for balances and shows the sentence, cash on hand and the next 30 days", () => {
    feeds.cashflow.state = {
      status: "ready",
      data: { granularity: "monthly", points: [
        { date: "2026-11", sales: 10000, expenses: 6000, balance: 14000 },
        { date: "2026-12", sales: 10000, expenses: 6000, balance: 18000 },
      ] },
    };
    const rent: RecurringSchedule = {
      id: 1, label: "Rent", expectedAmount: 5000, intervalDays: 30, isActive: true,
      nextDueDate: new Date(Date.now() + 5 * 86_400_000).toISOString(), dueState: "UPCOMING",
      sourcePatternId: null, categoryName: "Rent",
    } as unknown as RecurringSchedule;
    feeds.upcoming.state = { status: "ready", data: [rent] };

    render(<MemoryRouter><CashFlowSection businessProfileId={7} /></MemoryRouter>);

    expect(feeds.calls.at(-1)).toEqual([7, "monthly", true]);
    const section = screen.getByRole("region", { name: "Cash flow" });
    expect(section).toHaveTextContent(/came in and .*went out\. You kept .*8,000\.00, 40% of what came in\./);
    expect(section).toHaveTextContent(/18,000\.00/);
    expect(section).toHaveTextContent(/Up .*4,000\.00 since November 2026/);
    expect(section).toHaveTextContent(/1 payment in the next 30 days/);
    expect(within(section).getByText(/Rent/)).toBeInTheDocument();
    expect(within(section).getByRole("link", { name: /payment calendar/ })).toHaveAttribute("href", "/calendar");
    expect(section).not.toHaveTextContent(/lasts about/);
  });

  it("warns how long cash lasts when more goes out than comes in", () => {
    feeds.cashflow.state = {
      status: "ready",
      data: { granularity: "daily", points: [
        { date: "2026-12-01", sales: 0, expenses: 350, balance: 1000 },
        { date: "2026-12-02", sales: 0, expenses: 350, balance: 650 },
      ] },
    };
    feeds.upcoming.state = { status: "ready", data: [] };
    render(<MemoryRouter><CashFlowSection businessProfileId={7} /></MemoryRouter>);
    const section = screen.getByRole("region", { name: "Cash flow" });
    expect(section).toHaveTextContent(/no sales were recorded and .*700\.00 went out\./);
    // 700 over the 2 days shown: 350 a day, so 650 lasts 1 day.
    expect(section).toHaveTextContent(/lasts about 1 day\./);
    expect(section).toHaveTextContent(/No scheduled payments in the next 30 days\./);
  });

  it("offers a reload when cash flow fails to load", () => {
    feeds.cashflow.state = { status: "error", data: null };
    render(<MemoryRouter><CashFlowSection businessProfileId={7} /></MemoryRouter>);
    expect(screen.getByRole("button", { name: "Reload cash flow" })).toBeInTheDocument();
  });
});
