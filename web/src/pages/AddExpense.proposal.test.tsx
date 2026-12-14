// @vitest-environment jsdom
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ExpenseCategoryProvider, useExpenseCategories } from "../context/ExpenseCategoryContext";
import { AddExpense } from "./AddExpense";

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), save: vi.fn(), selected: { id: 1 } }));
vi.mock("../lib/api", () => ({ api: { get: mocks.get, post: mocks.post } }));
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ profile: { id: 17 } }) }));
vi.mock("../lib/useManualRecordCreate", () => ({ useManualRecordCreate: () => ({
  loading: false, busy: false, frozen: false, pending: null, error: null, ownerId: 17, save: mocks.save,
}) }));
vi.mock("../context/BusinessProfileContext", () => ({ useBusinessProfiles: () => ({ selected: mocks.selected }) }));
vi.mock("../components/Toast", () => ({ useToast: () => vi.fn() }));

const proposal = { categoryKey: "water", categoryName: "Water Expenses", reason: "For water bills and supply." };
const existing = { id: 3, name: "Utilities", businessProfileId: 1 };
const accepted = { id: 42, name: "Water Bill", businessProfileId: 1 };
const form = () => <MemoryRouter><ExpenseCategoryProvider><AddExpense /></ExpenseCategoryProvider></MemoryRouter>;

beforeEach(() => {
  mocks.selected = { id: 1 };
  mocks.get.mockReset().mockResolvedValue({ data: [existing] });
  mocks.save.mockReset();
  mocks.post.mockReset().mockResolvedValueOnce({ data: {
    suggestion: { categoryId: existing.id, categoryName: existing.name }, proposal,
  } });
});

async function offer() {
  const user = userEvent.setup();
  const view = render(form());
  await screen.findByRole("option", { name: "Utilities" });
  const category = screen.getByRole("combobox", { name: /^Category/ });
  await user.selectOptions(category, "3");
  await user.type(screen.getByLabelText(/^Description/), "Water bill");
  await user.click(screen.getByRole("button", { name: "Suggest a category" }));
  const create = await screen.findByRole("button", { name: "Create & apply" });
  return { user, category, create, view };
}

describe("manual expense category proposals", () => {
  it("keeps the accepted category when an overlapping refresh returns older categories", async () => {
    const { result } = renderHook(useExpenseCategories, { wrapper: ExpenseCategoryProvider });
    await waitFor(() => expect(result.current.loading).toBe(false));
    let finishAccept!: (value: unknown) => void;
    let finishRefresh!: (value: unknown) => void;
    mocks.post.mockReset().mockReturnValueOnce(new Promise((resolve) => { finishAccept = resolve; }));
    mocks.get.mockReturnValueOnce(new Promise((resolve) => { finishRefresh = resolve; }));
    const acceptance = result.current.acceptCategoryProposal(1, "water");
    let refresh!: Promise<void>;
    act(() => { refresh = result.current.refresh(); });
    expect(result.current.loading).toBe(true);
    await act(async () => { finishAccept({ data: accepted }); await acceptance; });
    expect(result.current.categories).toContainEqual(accepted);
    await act(async () => { finishRefresh({ data: [existing] }); await refresh; });
    expect(result.current.loading).toBe(false);
    expect(result.current.categories.map((category) => category.id).sort((a, b) => a - b)).toEqual([3, 42]);
  });

  it("creates the first category from a proposal without any existing match", async () => {
    const user = userEvent.setup();
    mocks.get.mockResolvedValue({ data: [] });
    mocks.post.mockReset().mockResolvedValueOnce({ data: { suggestion: null, proposal } })
      .mockResolvedValueOnce({ data: accepted });
    render(form());
    await user.type(screen.getByLabelText(/^Description/), "Water bill");
    await user.click(screen.getByRole("button", { name: "Suggest a category" }));
    const create = await screen.findByRole("button", { name: "Create & apply" });
    expect(screen.queryByRole("button", { name: "Choose existing" })).not.toBeInTheDocument();
    expect(screen.queryByText(/No clear match/)).not.toBeInTheDocument();
    await user.click(create);
    expect(screen.getByRole("combobox", { name: /^Category/ })).toHaveValue("42");
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("waits for confirmation and selects the returned category without saving an expense", async () => {
    mocks.post.mockResolvedValueOnce({ data: accepted });
    const { user, category, create } = await offer();
    expect(screen.getByText(proposal.reason)).toBeVisible();
    expect(screen.getByText(/Water Expenses/)).toBeVisible();
    expect(category).toHaveValue("3");
    expect(mocks.post).toHaveBeenCalledTimes(1);
    await user.click(create);
    expect(mocks.post).toHaveBeenLastCalledWith("/records/categories/suggestions/accept", {
      businessProfileId: 1, categoryKey: "water",
    });
    expect(category).toHaveValue("42");
    expect(category).toHaveDisplayValue("Water Bill");
    expect(screen.queryByRole("button", { name: "Create & apply" })).not.toBeInTheDocument();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it.each(["Dismiss", "Choose existing"])("keeps the existing selection for %s", async (label) => {
    const { user, category } = await offer();
    await user.click(screen.getByRole("button", { name: label }));
    expect(screen.queryByRole("button", { name: "Create & apply" })).not.toBeInTheDocument();
    if (label === "Choose existing") expect(category).toHaveFocus();
    expect(category).toHaveValue("3");
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("keeps the current category when acceptance fails and allows a retry", async () => {
    mocks.post.mockRejectedValueOnce(new Error("Network unavailable")).mockResolvedValueOnce({ data: accepted });
    const { user, category, create } = await offer();
    await user.click(create);
    expect(category).toHaveValue("3");
    await user.click(screen.getByRole("button", { name: "Create & apply" }));
    expect(category).toHaveValue("42");
    expect(mocks.post).toHaveBeenCalledTimes(3);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("never adds a late result to the next business's choices", async () => {
    let finish!: (value: unknown) => void;
    mocks.post.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { user, create, view } = await offer();
    await user.dblClick(create);
    expect(mocks.post).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Save expense" })).toBeDisabled();
    mocks.selected = { id: 2 };
    mocks.get.mockResolvedValue({ data: [{ id: 8, name: "Stock", businessProfileId: 2 }] });
    view.rerender(form());
    await screen.findByRole("option", { name: "Stock" });
    await act(async () => { finish({ data: accepted }); });
    expect(screen.queryByRole("option", { name: "Water Bill" })).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /^Category/ })).not.toHaveValue("42");
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
