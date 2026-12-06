// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GlobalSearch } from "./GlobalSearch";

const mocks = vi.hoisted(() => ({ get: vi.fn(), openChat: vi.fn(), selectProfile: vi.fn(), selected: { id: 1 }, categories: [{ id: 1, name: "Rice inventory" }] }));
vi.mock("../lib/api", () => ({ api: { get: mocks.get } }));
vi.mock("../context/BusinessProfileContext", () => ({ useBusinessProfiles: () => ({ selected: mocks.selected, profiles: [{ id: 1, name: "Rice store", type: "Retail" }], selectProfile: mocks.selectProfile }) }));
vi.mock("../context/ExpenseCategoryContext", () => ({ useExpenseCategories: () => ({ categories: mocks.categories }) }));
vi.mock("../context/AiChatContext", () => ({ useAiChat: () => ({ openChat: mocks.openChat }) }));
vi.mock("../context/ThemeContext", () => ({ useTheme: () => ({ theme: "light", toggleTheme: vi.fn() }), nextTheme: () => "dark" }));
// The "waiting for you" feeds are covered elsewhere; here they are empty so api.get only sees record searches.
vi.mock("../pages/dashboard/useDashboardFeeds", () => ({
  useUpcomingExpenses: () => ({ state: { status: "ready", data: [] } }),
  useCachedFeed: () => ({ state: { status: "ready", data: { expenses: 0, sales: 0, total: 0 } } }),
}));
function record(id: number, description: string) { return { id, type: "expense", description, date: "2026-10-13", amount: 12.34 }; }
async function page() {
  render(<MemoryRouter><GlobalSearch /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  // The palette is lazy-loaded on first open.
  await screen.findByRole("combobox", { name: "Search FinSight" }, { timeout: 5000 });
}
function query(value: string) { fireEvent.change(screen.getByRole("combobox", { name: "Search FinSight" }), { target: { value } }); }
beforeEach(() => {
  mocks.get.mockReset(); mocks.openChat.mockReset(); mocks.selectProfile.mockReset();
  mocks.categories = [{ id: 1, name: "Rice inventory" }];
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  mocks.get.mockResolvedValue({ data: { items: [], nextCursor: null } });
});

describe("global search palette", () => {
  it("opens empty with pages and actions, from the button and from Ctrl+K", async () => {
    render(<MemoryRouter><GlobalSearch /></MemoryRouter>);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    // The first open loads the palette chunk, which can take over a second on a cold run.
    expect(await screen.findByRole("dialog", { name: "Search FinSight" }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Payment calendar/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Add sale/ })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("closes from Esc on any control inside it and gives focus back to the search button", async () => {
    render(<MemoryRouter><GlobalSearch /></MemoryRouter>);
    const trigger = screen.getByRole("button", { name: "Search" });
    trigger.focus();
    fireEvent.click(trigger);
    await screen.findByRole("combobox", { name: "Search FinSight" }, { timeout: 5000 });
    fireEvent.keyDown(screen.getByRole("button", { name: /close search/ }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Search" })).toHaveFocus();
  });

  it("ignores Ctrl+K while a modal dialog is open, since the palette would open behind it", async () => {
    render(<MemoryRouter><GlobalSearch /></MemoryRouter>);
    const dialog = document.createElement("dialog");
    dialog.setAttribute("open", "");
    document.body.append(dialog);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    dialog.remove();
    // Give the lazy chunk the same chance it gets in the opening test.
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole("dialog", { name: "Search FinSight" })).not.toBeInTheDocument();
  });

  it("leaves focus with Ask FinSight instead of pulling it back to the search button", async () => {
    render(<MemoryRouter><GlobalSearch /></MemoryRouter>);
    const trigger = screen.getByRole("button", { name: "Search" });
    trigger.focus();
    fireEvent.click(trigger);
    await screen.findByRole("combobox", { name: "Search FinSight" }, { timeout: 5000 });
    query("ask");
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(mocks.openChat).toHaveBeenCalledWith("Dashboard");
    await waitFor(() => expect(screen.queryByRole("combobox")).not.toBeInTheDocument());
    expect(trigger).not.toHaveFocus();
  });

  it("keeps room for matching records when local matches would fill the list", async () => {
    mocks.categories = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, name: `Rice bin ${i + 1}` }));
    mocks.get.mockResolvedValue({ data: { items: [record(21, "Rice delivery")], nextCursor: null } });
    await page(); query("Rice");
    expect(await screen.findByRole("option", { name: /Rice delivery/ })).toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(30);
  });
});

describe("global search query ownership and retry", () => {
  it("immediately hides an old query's remote records and keeps matching local rows after failure", async () => {
    mocks.get.mockResolvedValueOnce({ data: { items: [record(11, "Previous coffee result")], nextCursor: null } });
    await page(); query("coffee");
    await screen.findByRole("option", { name: /Previous coffee result/ });
    mocks.get.mockRejectedValueOnce(new Error("Search unavailable"));
    query("Rice");
    expect(screen.queryByRole("option", { name: /Previous coffee result/ })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Rice inventory/ })).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("Search unavailable");
    expect(screen.getByRole("option", { name: /Rice store/ })).toBeInTheDocument();
    expect(screen.queryByText(/Nothing for/)).not.toBeInTheDocument();
    mocks.get.mockResolvedValueOnce({ data: { items: [record(12, "Rice supplier")], nextCursor: null } });
    fireEvent.click(screen.getByRole("button", { name: "Retry record search" }));
    await screen.findByRole("option", { name: /Rice supplier/ });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mocks.get.mock.calls.map(([, config]) => config.params.keyword)).toEqual(["coffee", "Rice", "Rice"]);
  });

  it("aborts a held old query and discards its response even when the transport resolves it", async () => {
    let release!: (value: unknown) => void;
    mocks.get.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    await page(); query("old");
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(1));
    const oldSignal = mocks.get.mock.calls[0]![1].signal as AbortSignal;
    query("Rice");
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
    expect(oldSignal.aborted).toBe(true);
    await act(async () => { release({ data: { items: [record(11, "Late old result")], nextCursor: null } }); });
    expect(screen.queryByRole("option", { name: /Late old result/ })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Rice inventory/ })).toBeInTheDocument();
  });

  it("announces failed empty searches without claiming there are no matching records", async () => {
    mocks.get.mockRejectedValueOnce(new Error("Offline"));
    await page(); query("zzzz");
    expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
    expect(screen.getByText("Record search could not finish.")).toBeInTheDocument();
    expect(screen.queryByText(/Nothing for/)).not.toBeInTheDocument();
  });

  it("keeps local assistant selection usable by keyboard when record search fails", async () => {
    mocks.get.mockRejectedValueOnce(new Error("Offline"));
    await page(); query("ask");
    await screen.findByRole("alert");
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(mocks.openChat).toHaveBeenCalledWith("Dashboard");
    // The palette closes once a result is chosen.
    await waitFor(() => expect(screen.queryByRole("combobox")).not.toBeInTheDocument());
  });
});
