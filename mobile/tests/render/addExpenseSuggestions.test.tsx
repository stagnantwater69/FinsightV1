import React from "react";
import * as SecureStore from "expo-secure-store";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testScreen } from "./support/screen";
import { businessProfile, categories } from "./support/fixtures";

const post = vi.fn();
const goBack = vi.fn();
const options = [
  ...categories,
  { id: 12, name: "Supplies", kind: "business" },
  { id: 13, name: "Household", kind: "personal" },
].map((category) => ({ ...category, businessProfileId: 1 }));

vi.mock("@react-navigation/native", () => ({
  usePreventRemove: () => {},
  useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
}));
vi.mock("../../src/context/AuthContext", () => ({ useAuth: () => ({ profile: { id: 17 } }) }));
vi.mock("../../src/context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({ selected: businessProfile, categories: options, refreshCategories: vi.fn() }),
}));
vi.mock("../../src/lib/api", () => ({
  api: { get: vi.fn().mockResolvedValue([]), post },
  getFieldErrors: () => ({}),
  errorMessage: String,
}));
vi.mock("../../src/components/DateField", () => ({ DateField: () => null }));

const { ThemeProvider } = await import("../../src/context/ThemeContext");
const { AddExpenseScreen: Screen } = await import("../../src/screens/records/AddExpenseScreen");
const AddExpenseScreen = testScreen(Screen);

const stock = { categoryId: 10, categoryName: "Stock" };
const bill = { categoryId: 11, categoryName: "Utilities" };
const history = { decision: "autoSelect", suggestion: { ...stock, source: "history" }, ruleOffer: stock };
const saved = { id: 91, type: "expense", businessProfileId: 1 };
const lookup = "/ai/suggest-category";
const expense = "/records/expenses";
const rule = "/records/categories/rules";
const paths = () => post.mock.calls.map(([path]) => path);

beforeEach(() => {
  post.mockReset();
  goBack.mockReset();
  (SecureStore as unknown as { __reset: () => void }).__reset();
});
afterEach(async () => { await cleanup(); vi.useRealTimers(); });

async function pause() {
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
}

async function start() {
  const q = await render(<ThemeProvider initialMode="light"><AddExpenseScreen navigation={{ goBack }} /></ThemeProvider>);
  await waitFor(() => expect(q.getByLabelText("Description").props.editable).toBe(true));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await fireEvent.changeText(q.getByLabelText("Amount (PHP)"), "500");
  await fireEvent.changeText(q.getByLabelText("Description"), "Rice");
  await fireEvent.changeText(q.getByLabelText("Vendor (optional)"), "Supplier");
  await pause();
  expect(paths()).toEqual([lookup]);
  return q;
}

describe("automatic suggestions in Add expense", () => {
  it("explains the automatic selection without another request", async () => {
    const reason = "You previously filed rice under Stock.";
    post.mockResolvedValueOnce({ ...history, suggestion: { ...history.suggestion, reason } });
    const q = await start();
    await fireEvent.press(q.getByRole("button", { name: "Why was Stock selected?" }));
    expect(q.getByText(reason)).toBeTruthy();
    expect(paths()).toEqual([lookup]);
  });

  it("offers two quick choices for an uncertain main suggestion without creating a rule", async () => {
    post.mockResolvedValueOnce({
      decision: "review",
      suggestion: { ...stock, reason: "For resale", alternatives: [{ ...bill, reason: "For shop use" }] },
    });
    const q = await start();
    expect(q.getByRole("button", { name: /Use Stock/ })).toBeTruthy();
    await fireEvent.press(q.getByRole("button", { name: /Use Utilities/ }));
    expect(q.getByRole("button", { name: "Utilities, category" })).toBeTruthy();
    expect(q.queryByRole("button", { name: /Use Stock/ })).toBeNull();
    expect(paths()).toEqual([lookup]);
  });

  it("resets consent when overriding a suggestion and re-enables automatic selection after clearing it", async () => {
    post.mockResolvedValue(history);
    const q = await start();
    await fireEvent.press(q.getByRole("checkbox", { name: /Always file/ }));
    await fireEvent.press(q.getByRole("button", { name: "Stock, category" }));
    await fireEvent.press(q.getByRole("button", { name: "Supplies" }));
    expect(q.queryByRole("checkbox")).toBeNull();
    await fireEvent.press(q.getByRole("button", { name: "Supplies, category" }));
    await fireEvent.press(q.getByRole("button", { name: "Stock" }));
    expect(q.getByRole("checkbox", { checked: false })).toBeTruthy();
    await fireEvent.press(q.getByRole("button", { name: "Stock, category" }));
    await fireEvent.press(q.getByRole("button", { name: "Clear selection" }));
    expect(q.getByRole("button", { name: "Choose a category, category" })).toBeTruthy();
    await fireEvent.changeText(q.getByLabelText("Description"), "Coffee beans");
    await pause();
    expect(q.getByRole("button", { name: "Stock, category" })).toBeTruthy();
    expect(paths()).toEqual([lookup, lookup]);
  });

  it("keeps every category available once and saves the owner's unrelated choice", async () => {
    post.mockResolvedValueOnce({
      decision: "review", suggestion: null, clarification: "purchasePurpose",
      alternatives: [{ ...bill, reason: "For shop use" }, { ...stock, reason: "For resale" }],
    }).mockResolvedValueOnce(saved);
    const q = await start();
    expect(q.getByText("What was this purchase for?")).toBeTruthy();
    await fireEvent.press(q.getByRole("button", { name: "Choose a category, category" }));
    expect(q.getByText("Suggested by FinSight")).toBeTruthy();
    for (const name of ["Stock", "Utilities", "Supplies", /^Household/]) {
      expect(q.getAllByRole("button", { name })).toHaveLength(1);
    }
    await fireEvent.press(q.getByRole("button", { name: "Supplies" }));
    expect(q.queryByText("What was this purchase for?")).toBeNull();
    vi.useRealTimers();
    await fireEvent.press(q.getByRole("button", { name: "Save expense" }));
    await waitFor(() => expect(goBack).toHaveBeenCalledTimes(1));
    expect(paths()).toEqual([lookup, expense]);
    expect(post.mock.calls[1]![1]).toMatchObject({ categoryId: 12 });
  });

  it("does not preselect on an older response without a decision or an unknown category ID", async () => {
    post.mockResolvedValueOnce({ suggestion: { ...stock, source: "rule" } })
      .mockResolvedValueOnce({ decision: "autoSelect", suggestion: { categoryId: 99, categoryName: "Other business" } });
    const q = await start();
    expect(q.getByRole("button", { name: "Choose a category, category" })).toBeTruthy();
    await fireEvent.changeText(q.getByLabelText("Description"), "Water");
    await pause();
    expect(paths()).toEqual([lookup, lookup]);
    expect(q.getByRole("button", { name: "Choose a category, category" })).toBeTruthy();
    await fireEvent.press(q.getByRole("button", { name: "Choose a category, category" }));
    expect(q.queryByText("Other business")).toBeNull();
  });

  it("keeps a manual choice through late automatic results and vendor changes", async () => {
    let resolve!: (value: typeof history) => void;
    post.mockReturnValueOnce(new Promise((finish) => { resolve = finish; })).mockResolvedValue(history);
    const q = await start();
    await fireEvent.press(q.getByRole("button", { name: "Choose a category, category" }));
    await fireEvent.press(q.getByRole("button", { name: "Supplies" }));
    await act(async () => { resolve(history); });
    expect(q.getByRole("button", { name: "Supplies, category" })).toBeTruthy();
    await fireEvent.changeText(q.getByLabelText("Vendor (optional)"), "Other store");
    await pause();
    expect(q.getByRole("button", { name: "Supplies, category" })).toBeTruthy();
    expect(q.queryByRole("checkbox")).toBeNull();
  });

  it("leaves an open picker stable until dismissal and clears an outdated automatic choice", async () => {
    let resolve!: (value: typeof history) => void;
    post.mockReturnValueOnce(new Promise((finish) => { resolve = finish; }));
    const q = await start();
    await fireEvent.press(q.getByRole("button", { name: "Choose a category, category" }));
    await act(async () => { resolve(history); });
    expect(q.queryByText("Suggested by FinSight")).toBeNull();
    await fireEvent.press(q.getByRole("button", { name: "Close without choosing" }));
    expect(q.getByRole("button", { name: "Stock, category" })).toBeTruthy();
    await fireEvent.changeText(q.getByLabelText("Description"), "");
    expect(q.getByRole("button", { name: "Choose a category, category" })).toBeTruthy();
    expect(q.queryByRole("checkbox")).toBeNull();
  });

  it("resets rule consent on vendor change and never writes an unchecked rule", async () => {
    post.mockResolvedValueOnce(history).mockResolvedValueOnce(history).mockResolvedValueOnce(saved);
    const q = await start();
    await fireEvent.press(q.getByRole("checkbox", { name: /Always file/ }));
    expect(q.getByRole("checkbox", { checked: true })).toBeTruthy();
    await fireEvent.changeText(q.getByLabelText("Vendor (optional)"), "Other store");
    await pause();
    expect(q.getByRole("checkbox", { checked: false })).toBeTruthy();
    vi.useRealTimers();
    await fireEvent.press(q.getByRole("button", { name: "Save expense" }));
    await waitFor(() => expect(goBack).toHaveBeenCalledTimes(1));
    expect(paths()).toEqual([lookup, lookup, expense]);
  });

  it("never saves a rule if the expense is rejected", async () => {
    post.mockResolvedValueOnce(history).mockRejectedValueOnce(Object.assign(new Error("Invalid amount"), { status: 400 }));
    const q = await start();
    await fireEvent.press(q.getByRole("checkbox", { name: /Always file/ }));
    vi.useRealTimers();
    await fireEvent.press(q.getByRole("button", { name: "Save expense" }));
    await waitFor(() => expect(q.getByRole("button", { name: "Save expense" })).toBeEnabled());
    expect(paths()).toEqual([lookup, expense]);
    expect(goBack).not.toHaveBeenCalled();
  });

  it("writes a checked rule after confirmed success and retries only the rule", async () => {
    let confirm!: (value: typeof saved) => void;
    post.mockResolvedValueOnce(history)
      .mockReturnValueOnce(new Promise((resolve) => { confirm = resolve; }))
      .mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce([]);
    const q = await start();
    await fireEvent.press(q.getByRole("checkbox", { name: /Always file/ }));
    expect(paths()).toEqual([lookup]);
    vi.useRealTimers();
    await fireEvent.press(q.getByRole("button", { name: "Save expense" }));
    await waitFor(() => expect(paths()).toEqual([lookup, expense]));
    await act(async () => { confirm(saved); });
    const retry = await q.findByRole("button", { name: "Retry rule" });
    expect(post.mock.calls[2]![1]).toEqual({
      businessProfileId: 1, rules: [{ kind: "itemVendor", text: "Rice", vendor: "Supplier", categoryId: 10 }],
    });
    await fireEvent.press(retry);
    await waitFor(() => expect(goBack).toHaveBeenCalledTimes(1));
    expect(paths()).toEqual([lookup, expense, rule, rule]);
    expect(post.mock.calls[3]![1]).toEqual(post.mock.calls[2]![1]);
  });
});
