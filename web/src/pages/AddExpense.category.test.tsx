// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddExpenseModal } from "../components/AddExpenseModal";
import { AddExpense } from "./AddExpense";

const mocks = vi.hoisted(() => ({ post: vi.fn(), save: vi.fn(), selected: { id: 1 }, remember: vi.fn() }));
vi.mock("../lib/api", () => ({ api: { post: mocks.post } }));
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ profile: { id: 17 } }) }));
vi.mock("../lib/useManualRecordCreate", () => ({ useManualRecordCreate: () => ({ loading: false, busy: false, frozen: false, pending: null, error: null, ownerId: 17, save: mocks.save }) }));
vi.mock("../context/BusinessProfileContext", () => ({ useBusinessProfiles: () => ({ selected: mocks.selected }) }));
vi.mock("../context/ExpenseCategoryContext", () => ({ useExpenseCategories: () => ({
  categories: [
    { id: 2, name: "Supplies" }, { id: 3, name: "Utilities" },
    { id: 4, name: "Inventory" }, { id: 5, name: "Groceries", kind: "personal" },
    { id: 6, name: "Other business stock", businessProfileId: 9 },
  ], loading: false,
  recentCategoryIds: [3], rememberCategory: mocks.remember,
}) }));
vi.mock("../components/Toast", () => ({ useToast: () => vi.fn() }));

beforeEach(() => { mocks.post.mockReset(); mocks.save.mockReset(); mocks.remember.mockReset(); mocks.selected = { id: 1 }; });

describe("manual expense categories", () => {
  it("remembers the chosen category and offers no separate search control", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><AddExpense /></MemoryRouter>);
    await user.selectOptions(screen.getByLabelText(/^Category/), "2");
    expect(mocks.remember).toHaveBeenCalledWith(2);
    expect(screen.getByRole("group", { name: "Recently used" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Search categories" })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(/^Category/), "3");
    expect(screen.getByRole("combobox", { name: /^Category/ })).toHaveValue("3");
  });
});

if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
}

const form = (surface = "page") => (
  <MemoryRouter>
    {surface === "popup"
      ? <AddExpenseModal businessProfileId={mocks.selected.id} open onClose={vi.fn()} onSaved={vi.fn()} />
      : <AddExpense />}
  </MemoryRouter>
);
const category = () => screen.getByRole("combobox", { name: /^Category/ });
const change = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const advance = async (ms = 500) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const supplies = { categoryId: 2, categoryName: "Supplies" };
const utilities = { categoryId: 3, categoryName: "Utilities" };
const match = { data: { decision: "autoSelect", suggestion: { ...supplies, source: "history" }, ruleOffer: supplies } };
const rulePath = "/records/categories/rules";
const ruleCheckbox = () => screen.getByRole("checkbox", { name: /Always file Printer paper from Stationery shop under Supplies/i });

describe("automatic expense categories", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it.each(["page", "popup"])("waits for a pause then fills the %s without a suggestion button", async (surface) => {
    mocks.post.mockResolvedValue(match);
    render(form(surface));
    change(/^Description/, "Printer");
    await advance(350);
    change(/^Description/, "Printer paper");
    change(/^Vendor/, "Stationery shop");
    expect(screen.queryByRole("button", { name: "Suggest a category" })).toBeNull();
    await advance(499);
    expect(mocks.post).not.toHaveBeenCalled();
    await advance(1);
    expect(mocks.post).toHaveBeenCalledExactlyOnceWith("/ai/suggest-category", {
      businessProfileId: 1, description: "Printer paper", vendor: "Stationery shop",
      includeReviewChoices: true, mode: "automatic",
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(category()).toHaveValue("2");
    expect(ruleCheckbox()).not.toBeChecked();
    change(/^Description/, "");
    expect(category()).toHaveValue("");
    expect(screen.queryByRole("checkbox", { name: /Always file/ })).toBeNull();
  });

  it("keeps an automatic match cleared until the item or vendor changes", async () => {
    mocks.post.mockResolvedValue(match);
    render(form());
    change(/^Description/, "Printer paper");
    await advance();
    expect(category()).toHaveValue("2");
    change(/^Category/, "");
    await advance();
    expect(category()).toHaveValue("");
    expect(mocks.post).toHaveBeenCalledTimes(1);
    change(/^Vendor/, "Stationery shop");
    await advance();
    expect(category()).toHaveValue("2");
  });

  it("excludes other profiles' categories from both the choices and the selected value", async () => {
    mocks.post.mockResolvedValue({ data: {
      decision: "autoSelect", suggestion: { categoryId: 6, categoryName: "Other business stock", source: "rule" },
    } });
    render(form());
    change(/^Description/, "Paper");
    await advance();
    expect(screen.queryByRole("option", { name: "Other business stock" })).toBeNull();
    expect(category()).toHaveValue("");
  });

  it("skips automatic lookups when recording a calendar payment", async () => {
    mocks.post.mockResolvedValue(match);
    render(<AddExpenseModal businessProfileId={1} open onClose={vi.fn()} onSaved={vi.fn()}
      title="Record payment" automaticSuggestions={false} />);
    change(/^Description/, "Printer paper");
    await advance();
    expect(mocks.post).not.toHaveBeenCalled();
    expect(category()).toHaveValue("");
  });

  const proposal = { categoryKey: "water", categoryName: "Water Expenses", reason: "Water bills" };

  it.each([
    { type: "an AI reply", suggestion: { ...utilities, source: "ai" }, proposal: undefined },
    { type: "a new category proposal", suggestion: { ...utilities, source: "local" }, proposal },
  ])("refuses automatic selection from $type even if marked autoSelect", async ({ suggestion, proposal }) => {
    mocks.post.mockResolvedValue({ data: { decision: "autoSelect", suggestion, proposal } });
    render(form());
    change(/^Description/, "Water bill");
    await advance();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(category()).toHaveValue("");
  });

  it.each(["pending", "deferred"])("discards a %s proposal after a manual selection", async (status) => {
    let finish!: (value: unknown) => void;
    mocks.post.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(form());
    change(/^Description/, "Water bill");
    await advance();
    const resolve = () => act(async () => { finish({ data: { decision: "review", suggestion: utilities, proposal } }); });
    if (status === "deferred") {
      fireEvent.focus(category());
      await resolve();
    }
    change(/^Category/, "4");
    if (status === "pending") await resolve();
    else fireEvent.blur(category());
    expect(screen.queryByRole("button", { name: "Create & apply" })).toBeNull();
    expect(category()).toHaveValue("4");
  });

  it("orders suggestions before recent and remaining choices, preserving every ID once", async () => {
    mocks.post.mockResolvedValue({ data: {
      suggestion: utilities, alternatives: [
        { categoryId: 5, categoryName: "Groceries" }, utilities, { categoryId: 999, categoryName: "Unknown" },
      ],
    } });
    render(form());
    change(/^Description/, "Water delivery");
    await advance();
    const select = category() as HTMLSelectElement;
    expect(select).toHaveValue("");
    expect([...select.options].filter((o) => Number(o.value)).map((o) => o.value)).toEqual(["3", "5", "2", "4"]);
    const suggested = within(select).getByRole("group", { name: "Suggested by FinSight" });
    expect(within(suggested).getByRole("option", { name: "Groceries (Personal)" })).toBeInTheDocument();
    expect(within(select).queryByRole("group", { name: "Recently used" })).toBeNull();
    expect(within(select).getByRole("option", { name: /Add a category/ })).toBeInTheDocument();
  });

  it("asks for purpose, applies a tap and allows a different dropdown choice", async () => {
    mocks.post.mockResolvedValue({ data: { decision: "review", suggestion: null, clarification: "purchasePurpose", alternatives: [
      { ...supplies, reason: "Items used to make products." },
      { ...utilities, reason: "Water and electricity bills." },
    ] } });
    render(form());
    change(/^Description/, "Water delivery");
    await advance();
    expect(screen.getByText("What was this purchase for?")).toBeVisible();
    expect(screen.getByText("Items used to make products.")).toBeVisible();
    expect(category()).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Use Utilities" }));
    expect(category()).toHaveValue("3");
    expect(screen.queryByText("What was this purchase for?")).toBeNull();
    change(/^Category/, "4");
    expect(category()).toHaveValue("4");
    expect(screen.getByRole("group", { name: "Suggested by FinSight" })).toBeInTheDocument();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it("ignores older replies and never overwrites a manual choice during a request or on a vendor change", async () => {
    let finishFirst!: (value: unknown) => void;
    let finishNext!: (value: unknown) => void;
    mocks.post.mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishNext = resolve; })).mockResolvedValue(match);
    render(form());
    change(/^Description/, "Paper");
    await advance();
    change(/^Description/, "Water bill");
    await advance();
    expect(mocks.post.mock.calls[0][2].signal.aborted).toBe(true);
    change(/^Category/, "4");
    await act(async () => { finishNext({ data: { decision: "autoSelect", suggestion: utilities } }); });
    await act(async () => { finishFirst(match); });
    expect(category()).toHaveValue("4");
    change(/^Vendor/, "Stationery shop");
    await advance();
    expect(category()).toHaveValue("4");
    expect(screen.queryByRole("checkbox", { name: /Always file/ })).toBeNull();
  });

  it("holds the result while the owner is using the dropdown", async () => {
    mocks.post.mockResolvedValue(match);
    render(form());
    change(/^Description/, "Printer paper");
    fireEvent.focus(category());
    await advance();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(category()).toHaveValue("");
    expect(screen.queryByRole("group", { name: "Suggested by FinSight" })).toBeNull();
    fireEvent.blur(category());
    expect(category()).toHaveValue("2");
  });

  it("applies only the latest match and clears the automatic selection when its vendor changes", async () => {
    let finish!: (value: unknown) => void;
    mocks.post.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce({ data: { decision: "autoSelect", suggestion: utilities } });
    render(form());
    change(/^Description/, "Paper");
    await advance();
    change(/^Description/, "Electricity bill");
    await advance();
    expect(category()).toHaveValue("3");
    await act(async () => { finish(match); });
    expect(category()).toHaveValue("3");
    change(/^Vendor/, "Power company");
    expect(category()).toHaveValue("");
  });

  it("does not select or submit a category missing from the business", async () => {
    mocks.post.mockResolvedValue({ data: {
      decision: "autoSelect", suggestion: { categoryId: 999, categoryName: "Unavailable" },
    } });
    render(form());
    change(/^Description/, "Paper");
    change(/^Amount/, "20");
    await advance();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(category()).toHaveValue("");
    expect(screen.queryByRole("option", { name: "Unavailable" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save expense" }));
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("preserves an existing duplicate selection through lookup and save", async () => {
    mocks.post.mockResolvedValue(match);
    const duplicateFrom = { description: "Printer paper", vendor: "Stationery shop", categoryId: 4, amount: 100 };
    render(<MemoryRouter initialEntries={[{ pathname: "/", state: { duplicateFrom } }]}><AddExpense /></MemoryRouter>);
    change(/^Description/, "Printer paper A4");
    await advance();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(category()).toHaveValue("4");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save expense" })); });
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ categoryId: 4 }));
  });

  it("discards an in-flight suggestion when switching businesses", async () => {
    let finish!: (value: unknown) => void;
    mocks.post.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const view = render(form());
    change(/^Description/, "Printer paper");
    await advance();
    mocks.selected = { id: 2 };
    view.rerender(form());
    await act(async () => { finish(match); });
    expect(category()).toHaveValue("");
    expect(screen.queryByRole("group", { name: "Suggested by FinSight" })).toBeNull();
  });

  it("keeps the ordinary dropdown usable after a failed lookup", async () => {
    mocks.post.mockRejectedValue(new Error("Offline"));
    render(form());
    change(/^Description/, "Paper");
    await advance();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    change(/^Category/, "4");
    expect(category()).toHaveValue("4");
  });

  it.each(["page", "popup"])("saves a checked rule after the expense and retries only the rule on the %s", async (surface) => {
    let finishSave!: (value: unknown) => void;
    mocks.save.mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));
    mocks.post.mockResolvedValueOnce(match).mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce({ data: [] });
    render(form(surface));
    change(/^Amount/, "75");
    change(/^Description/, "Printer paper");
    change(/^Vendor/, "Stationery shop");
    await advance();
    fireEvent.click(ruleCheckbox());
    fireEvent.click(screen.getByRole("button", { name: /Save expense/i }));
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ categoryId: 2, businessProfileId: 1, amount: 75 }));
    expect(mocks.post).toHaveBeenCalledTimes(1);
    await act(async () => { finishSave({ id: 1 }); });
    expect(mocks.post).toHaveBeenLastCalledWith(rulePath, {
      businessProfileId: 1,
      rules: [{ kind: "itemVendor", text: "Printer paper", vendor: "Stationery shop", categoryId: 2 }],
    });
    const retry = screen.getByRole("button", { name: "Retry rule" });
    await act(async () => { fireEvent.click(retry); });
    expect(mocks.post.mock.calls.map(([path]) => path)).toEqual(["/ai/suggest-category", rulePath, rulePath]);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it("saves just the expense when the owner leaves the rule unchecked", async () => {
    mocks.post.mockResolvedValue(match);
    mocks.save.mockResolvedValue({ id: 1 });
    render(form("popup"));
    change(/^Amount/, "75");
    change(/^Description/, "Printer paper");
    change(/^Vendor/, "Stationery shop");
    await advance();
    expect(ruleCheckbox()).not.toBeChecked();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save expense" })); });
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it("clears consent after changing category and never saves a rule for a failed expense", async () => {
    mocks.post.mockResolvedValue(match);
    mocks.save.mockRejectedValueOnce(new Error("Failed to save"));
    render(form());
    change(/^Amount/, "100");
    change(/^Description/, "Printer paper");
    change(/^Vendor/, "Stationery shop");
    await advance();
    fireEvent.click(ruleCheckbox());
    change(/^Category/, "4");
    expect(screen.queryByRole("checkbox", { name: /Always file/ })).toBeNull();
    change(/^Category/, "2");
    expect(ruleCheckbox()).not.toBeChecked();
    fireEvent.click(ruleCheckbox());
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Save expense/i })); });
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });
});
