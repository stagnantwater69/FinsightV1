// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { RecoveryTargetPage, type RecoveryTarget } from "./RecoveryTargetPage";
import { beginServerStateSession, endServerStateSession } from "../lib/serverStateCache";

let current: RecoveryTarget;
let businessId: number;
const get = vi.fn();
const openChat = vi.fn();

const below: RecoveryTarget = {
  asOf: "2026-12-17", month: "2026-12", status: "below_target", target: 50_000, sales: 32_500, progress: 65,
  remaining: 17_500, salesAboveTarget: 0, estimatedProfit: -10_500,
  excluded: { count: 0, amount: 0 }, reviewReasons: [],
  contributionMargin: 19_500, marginRatio: 0.6, marginPercent: 60, marginBasis: "this_month", marginBasisMonth: "2026-12",
  marginWarning: null,
  costs: { fixed: 30_000, recordedFixed: 15_000, expectedBills: 15_000, variable: 13_000, total: 43_000 },
  pending: { count: 0, amount: 0, significant: false },
  categories: [
    { categoryId: 1, name: "Rent", costType: "FIXED", amount: 15_000 },
    { categoryId: 2, name: "Ingredients", costType: "VARIABLE", amount: 13_000 },
  ],
  expectedBills: [{ label: "Salaries", dueDate: "2026-12-30", amount: 15_000 }],
  history: [
    { month: "2026-11", sales: 45_000, target: 50_000, status: "below_target" },
    { month: "2026-12", sales: 32_500, target: 50_000, status: "in_progress" },
  ],
  insights: [{ kind: "what_if", title: "How bills move your target", message: "Each ₱1,000 change in monthly bills moves your target by about ₱1,666.67." }],
};

vi.mock("../lib/api", () => ({ api: { get: (...args: unknown[]) => get(...args) } }));
vi.mock("../context/BusinessProfileContext", () => ({ useBusinessProfiles: () => ({ selected: { id: businessId, name: "Shop" } }) }));
vi.mock("../context/AiChatContext", () => ({ useAiChat: () => ({ openChat }) }));

const renderPage = () => render(<MemoryRouter><RecoveryTargetPage /></MemoryRouter>);
const hero = async () => within((await screen.findByRole("heading", { name: "Monthly recovery target" })).closest(".card") as HTMLElement);

beforeEach(() => {
  current = below;
  businessId = 7;
  get.mockReset().mockImplementation(async () => ({ data: current }));
  openChat.mockReset();
  beginServerStateSession(17);
});
afterEach(() => endServerStateSession());

describe("Recovery target page", () => {
  it("shows the monthly target, progress and gap without daily pacing", async () => {
    current = Object.assign({}, below, { dailyNeeded: 1166.67, openDaysLeft: 15 });
    renderPage();
    const card = await hero();
    expect(card.getByText("₱50,000.00")).toBeInTheDocument();
    expect(card.getByText("Below target")).toBeInTheDocument();
    expect(card.getByText("65%")).toBeInTheDocument();
    expect(card.getByText("Sales still needed").parentElement).toHaveTextContent("₱17,500.00");
    expect(card.getByText("Estimated operating loss").parentElement).toHaveTextContent("₱10,500.00");
    expect(card.getByText("Sales so far").parentElement).toHaveTextContent("₱32,500.00");
    expect(card.getByText("Break-even target").parentElement).toHaveTextContent("₱50,000.00");
    expect(screen.queryByText(/open days left/)).not.toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Recovery progress" })).toHaveAttribute("aria-valuenow", "65");
    expect(screen.getByText("Salaries")).toBeInTheDocument();
  });

  it("separates sales above target from profit and keeps the full progress value accessible", async () => {
    current = { ...below, status: "exceeded", progress: 200, sales: 100_000, salesAboveTarget: 50_000,
      remaining: 0, estimatedProfit: 30_000 };
    renderPage();
    const card = await hero();
    expect(card.getByText("Sales above target").parentElement).toHaveTextContent("₱50,000.00");
    expect(card.getByText("Estimated operating profit").parentElement).toHaveTextContent("₱30,000.00");
    expect(card.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "200% of target");
    expect(card.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
    expect(card.queryByText("Sales still needed")).not.toBeInTheDocument();
  });

  it("shows the peso split and lets owners open bills and see what is expected", async () => {
    renderPage();
    await hero();
    expect(screen.getByRole("heading", { name: "Where each ₱1 goes" })).toBeVisible();
    expect(screen.getByText("₱0.60")).toBeVisible();
    expect(screen.getByText("₱0.40")).toBeVisible();
    const bills = screen.getByText("Monthly bills").closest("summary")!;
    await userEvent.click(bills);
    expect(bills.parentElement).toHaveAttribute("open");
    expect(screen.getByText("Rent")).toBeVisible();
    expect(screen.getByText(/Expected Dec 30/)).toBeVisible();
    await userEvent.click(bills);
    expect(bills.parentElement).not.toHaveAttribute("open");
  });

  it("uses a break-even message when costs are covered exactly", async () => {
    current = { ...below, status: "reached", progress: 100, sales: 50_000, remaining: 0, estimatedProfit: 0 };
    renderPage();
    const card = await hero();
    expect(card.getByText("Operating costs covered")).toBeVisible();
    expect(card.queryByText("Sales still needed")).not.toBeInTheDocument();
    expect(card.queryByText("Estimated operating loss")).not.toBeInTheDocument();
  });

  it("never shows a target when the margin is not positive", async () => {
    current = { ...below, status: "no_positive_margin", target: null, progress: null, remaining: null, marginRatio: -0.2, marginPercent: -20, marginWarning: "negative" };
    renderPage();
    const card = await hero();
    expect(card.getByText("No break-even yet")).toBeInTheDocument();
    expect(card.queryByText("₱50,000.00")).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.getByText(/supplies & sales costs exceed/i)).toBeInTheDocument();
    expect(screen.queryByText(/of every ₱1/)).not.toBeInTheDocument();
  });

  it("discards the previous business's figures even if loading the next one fails", async () => {
    const view = renderPage();
    await hero();
    businessId = 8;
    get.mockRejectedValueOnce(new Error("Offline"));
    view.rerender(<MemoryRouter><RecoveryTargetPage /></MemoryRouter>);
    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByText("Monthly recovery target")).not.toBeInTheDocument();
    expect(screen.queryByText("65%")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await hero();
    expect(get.mock.lastCall?.[1].params.businessProfileId).toBe(8);
  });

  it("ignores a late response from a different business", async () => {
    let finish!: (value: { data: RecoveryTarget }) => void;
    get.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const view = renderPage();
    await waitFor(() => expect(get).toHaveBeenCalled());
    businessId = 9;
    view.rerender(<MemoryRouter><RecoveryTargetPage /></MemoryRouter>);
    await hero();
    await act(async () => finish({ data: { ...below, progress: 31 } }));
    expect(screen.getByText("65%")).toBeInTheDocument();
    expect(screen.queryByText("31%")).not.toBeInTheDocument();
  });

  it("labels a previous-month estimate and keeps it out of the current sales split", async () => {
    current = { ...below, status: "needs_review", sales: 0, progress: null, remaining: null,
      marginBasis: "previous_month", marginBasisMonth: "2026-11", reviewReasons: ["Check this month's supplies."],
      excluded: { count: 1, amount: 60000 } };
    renderPage();
    const card = await hero();
    expect(card.getByText(/provisional estimate/i)).toHaveTextContent(/November/);
    expect(card.getByText("Check this month's supplies.")).toBeInTheDocument();
    expect(card.getByText(/₱60,000.00/)).toHaveTextContent(/excluded/i);
    expect(card.getByRole("link", { name: "Review in Records" })).toHaveAttribute("href", "/records?dateFrom=2026-12-01&dateTo=2026-12-17");
    expect(screen.queryByText(/of every ₱1/)).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("suppresses unsupported profit and sales prompts when supplies are missing", async () => {
    current = { ...below, status: "needs_review", target: null, marginRatio: null, marginPercent: null,
      estimatedProfit: 2500, progress: null, remaining: null, reviewReasons: ["Check supplies and sales costs."] };
    renderPage();
    const card = await hero();
    expect(card.queryByText(/₱2,500.00/)).not.toBeInTheDocument();
    expect(screen.queryByText(/record some sales/i)).not.toBeInTheDocument();
    expect(screen.getByText(/check supplies and sales costs/i)).toBeInTheDocument();
  });

  it("offers an explanation only when the owner opens Ask FinSight", async () => {
    renderPage();
    await hero();
    expect(openChat).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Ask FinSight" }));
    expect(openChat.mock.calls[0][1]).toMatch(/explain my recovery target for this month/i);
  });

  it("validates a custom trend range and keeps the hero on this month", async () => {
    renderPage();
    await hero();
    await userEvent.selectOptions(screen.getByLabelText("Months shown"), "custom");
    const start = screen.getByLabelText("Start month");
    const end = screen.getByLabelText("End month");
    const apply = screen.getByRole("button", { name: "Apply" });
    fireEvent.change(start, { target: { value: "2023-12" } });
    expect(apply).toBeDisabled();
    fireEvent.change(start, { target: { value: "2025-11" } });
    fireEvent.change(end, { target: { value: "2027-01" } });
    expect(apply).toBeDisabled();
    fireEvent.change(end, { target: { value: "2025-10" } });
    expect(apply).toBeDisabled();
    fireEvent.change(end, { target: { value: "2025-12" } });
    current = { ...below, history: [{ month: "2025-11", sales: 500, target: null, status: "needs_review" }] };
    await userEvent.click(apply);
    expect(await screen.findByText("November 2025")).toBeInTheDocument();
    expect(get.mock.lastCall?.[1].params).toEqual({ businessProfileId: 7, startMonth: "2025-11", endMonth: "2025-12" });
    expect(screen.getByText("Needs review")).toBeInTheDocument();
    expect(screen.getByText("65%")).toBeInTheDocument();
  });

  it("shows six recent rows first and expands the selected history without another request", async () => {
    current = { ...below, history: Array.from({ length: 12 }, (_, i) => ({
      month: "2026-" + String(i + 1).padStart(2, "0"), sales: 500, target: 750, status: "below_target",
    })) };
    renderPage();
    await hero();
    expect(screen.queryByText("January 2026")).not.toBeInTheDocument();
    const calls = get.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "Show all 12 months" }));
    expect(screen.getByText("January 2026")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Show recent 6 months" }));
    expect(screen.queryByText("January 2026")).not.toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(calls);
  });

  it("invites a new business to add records instead of showing numbers", async () => {
    current = {
      ...below, status: "insufficient_data", target: null, sales: 0, progress: null, remaining: null, marginRatio: null,
      costs: { fixed: 0, recordedFixed: 0, expectedBills: 0, variable: 0, total: 0 }, categories: [], expectedBills: [],
      history: below.history.map((m) => ({ ...m, sales: 0, target: null })), insights: [],
    };
    renderPage();
    expect(await screen.findByText("Start tracking your recovery target")).toBeInTheDocument();
  });

  it("offers the four record actions", async () => {
    renderPage();
    await hero();
    await userEvent.click(screen.getByRole("button", { name: "+ Add record" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Add sale", "Add expense", "Scan receipt", "Import CSV"]);
  });
});
