import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CategorySuggestionAction } from "../../src/components/CategorySuggestionAction";
import { ThemeProvider } from "../../src/context/ThemeContext";
import { CategoryRulesCard } from "../../src/screens/categories/CategoryRulesCard";
import type { CategorySuggestionResult } from "../../src/lib/types";
import { categories } from "./support/fixtures";

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("../../src/lib/api", () => ({ api: { get, post }, errorMessage: String }));

beforeEach(() => {
  get.mockReset().mockResolvedValue([]);
  post.mockReset();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  await cleanup();
  vi.useRealTimers();
});

async function afterPause() {
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
}

describe("missing manual categories", () => {
  const accepted = { id: 42, name: "Water Bill", businessProfileId: 1, description: null, createdAt: "2026-12-14" };
  const proposal = { categoryName: "Water Expenses", categoryKey: "water", reason: "For water bills and supply." };

  async function offer() {
    post.mockResolvedValueOnce({ suggestion: { categoryId: 11, categoryName: "Utilities" }, proposal });
    const onApply = vi.fn();
    const onChooseExisting = vi.fn();
    const onAcceptProposal = vi.fn();
    const form = (description: string) => (
      <ThemeProvider initialMode="light">
        <CategorySuggestionAction businessId={1} description={description} categories={categories} value={10}
          onApply={onApply} onChooseExisting={onChooseExisting} onAcceptProposal={onAcceptProposal} />
      </ThemeProvider>
    );
    const q = await render(form("Water bill"));
    await afterPause();
    const create = q.getByRole("button", { name: "Create & apply" });
    return { q, form, create, onApply, onChooseExisting, onAcceptProposal };
  }

  it("waits for approval and applies the returned category ID", async () => {
    const { q, create, onApply, onAcceptProposal } = await offer();
    expect(q.getByText(proposal.reason)).toBeTruthy();
    expect(q.getByText(/Water Expenses/)).toBeTruthy();
    expect(onAcceptProposal).not.toHaveBeenCalled();
    expect(onApply).not.toHaveBeenCalled();
    onAcceptProposal.mockResolvedValueOnce(accepted);
    await fireEvent.press(create);
    expect(onAcceptProposal).toHaveBeenCalledExactlyOnceWith("water");
    expect(onApply).toHaveBeenCalledExactlyOnceWith(42);
    expect(post).toHaveBeenCalledTimes(1);
    expect(q.queryByRole("button", { name: "Create & apply" })).toBeNull();
  });

  it.each(["Choose existing", "Dismiss"])("skips creation on %s", async (label) => {
    const { q, onApply, onAcceptProposal, onChooseExisting } = await offer();
    await fireEvent.press(q.getByRole("button", { name: label }));
    expect(onAcceptProposal).not.toHaveBeenCalled();
    expect(onChooseExisting).toHaveBeenCalledTimes(label === "Choose existing" ? 1 : 0);
    expect(onApply).not.toHaveBeenCalled();
    expect(q.queryByRole("button", { name: "Create & apply" })).toBeNull();
  });

  it("never applies a category returned for another business", async () => {
    const { create, onApply, onAcceptProposal } = await offer();
    onAcceptProposal.mockResolvedValueOnce({ ...accepted, businessProfileId: 2 });
    await fireEvent.press(create);
    expect(onAcceptProposal).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("discards a late acceptance after the expense changes", async () => {
    const { q, create, form, onApply, onAcceptProposal } = await offer();
    let finish!: (value: typeof accepted) => void;
    onAcceptProposal.mockReturnValueOnce(new Promise<typeof accepted>((resolve) => { finish = resolve; }));
    await fireEvent.press(create);
    expect(onAcceptProposal).toHaveBeenCalledTimes(1);
    await q.rerender(form("Rent"));
    await act(async () => { finish(accepted); });
    expect(onApply).not.toHaveBeenCalled();
  });
});

describe("Add Expense category suggestions", () => {
  it("runs one automatic lookup after 500ms of quiet typing and skips blank descriptions", async () => {
    post.mockResolvedValue({ suggestion: null });
    const tree = (text: string, vendor?: string) => (
      <ThemeProvider initialMode="light">
        <CategorySuggestionAction businessId={1} description={text} vendor={vendor} categories={categories} value={null} onApply={vi.fn()} />
      </ThemeProvider>
    );
    const q = await render(tree("   "));
    await afterPause();
    await q.rerender(tree("Ri"));
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    await q.rerender(tree("Rice", " Shop "));
    await act(async () => { await vi.advanceTimersByTimeAsync(499); });
    expect(post).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(post).toHaveBeenCalledExactlyOnceWith("/ai/suggest-category", {
      businessProfileId: 1, description: "Rice", vendor: "Shop", mode: "automatic", includeReviewChoices: true,
    }, expect.any(AbortSignal));
    expect(q.queryByRole("button", { name: "Suggest a category" })).toBeNull();
    await q.rerender(tree(" Rice ", "Shop"));
    await afterPause();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("asks for purchase purpose without applying a category or saving a rule", async () => {
    post.mockResolvedValueOnce({
      suggestion: null,
      clarification: "purchasePurpose",
      alternatives: [
        { categoryId: 10, categoryName: "Stock", reason: "Bought for resale." },
        { categoryId: 11, categoryName: "Utilities", reason: "Used to run the shop." },
      ],
    });
    const onApply = vi.fn();
    const q = await render(
      <ThemeProvider initialMode="light">
        <CategorySuggestionAction businessId={1} description="Water" categories={categories} value={null} onApply={onApply} />
      </ThemeProvider>,
    );
    await afterPause();

    expect(q.getByText("What was this purchase for?")).toBeTruthy();
    expect(onApply).not.toHaveBeenCalled();
    await fireEvent.press(q.getByRole("button", { name: /Use Utilities/ }));
    expect(onApply).toHaveBeenCalledWith(11);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("discards a pending result after the business changes", async () => {
    let complete: (value: CategorySuggestionResult) => void = () => {};
    post.mockReturnValueOnce(new Promise<CategorySuggestionResult>((resolve) => { complete = resolve; }));
    const onApply = vi.fn();
    const tree = (businessId: number) => (
      <ThemeProvider initialMode="light">
        <CategorySuggestionAction businessId={businessId} description="Rice" categories={categories} value={null} onApply={onApply} />
      </ThemeProvider>
    );
    const q = await render(tree(1));
    await afterPause();
    expect(post).toHaveBeenCalledTimes(1);
    await q.rerender(tree(2));
    await act(async () => {
      complete({ suggestion: null, clarification: "purchasePurpose", alternatives: [
        { categoryId: 10, categoryName: "Stock", reason: "For sale" },
        { categoryId: 11, categoryName: "Utilities", reason: "For business use" },
      ] });
    });

    expect(q.queryByText("What was this purchase for?")).toBeNull();
    expect(onApply).not.toHaveBeenCalled();
    expect(post.mock.calls[0][2].aborted).toBe(true);
  });
});

describe("Category filing rules", () => {
  it.each([
    ["  COKE 1.5L  ", ["Coke 1.5L"]],
    ["  Coke 1500ml  ", ["Coke 1.5L", "Coke 1500ml"]],
  ])("saves only distinct wording supplied for the item and shop (%s)", async (alternate, expected) => {
    post.mockResolvedValueOnce(expected.map((description, index) => ({
      id: index + 1,
      kind: "itemVendor",
      label: `${description} from Supplier`,
      categoryName: "Stock",
    })));
    const q = await render(
      <ThemeProvider initialMode="light">
        <CategoryRulesCard businessProfileId={17} categories={categories} />
      </ThemeProvider>,
    );

    await fireEvent.press(q.getByRole("button", { name: "An item from a shop" }));
    await fireEvent.changeText(q.getByLabelText("Item name"), "Coke 1.5L");
    await fireEvent.changeText(q.getByLabelText("Shop name"), " Supplier ");
    await fireEvent.changeText(q.getByLabelText("Alternate item description (optional)"), alternate);
    await fireEvent.press(q.getByRole("button", { name: "Choose a category, category" }));
    await fireEvent.press(q.getByRole("button", { name: "Stock" }));

    expect(post).not.toHaveBeenCalled();
    await fireEvent.press(q.getByRole("button", { name: "Add rule" }));
    expect(post).toHaveBeenCalledExactlyOnceWith("/records/categories/rules", {
      businessProfileId: 17,
      rules: expected.map((description) => ({ kind: "itemVendor", text: description, vendor: "Supplier", categoryId: 10 })),
    });
    for (const description of expected) {
      expect(q.getByRole("button", { name: `Remove the rule for ${description} from Supplier` })).toBeTruthy();
    }
  });
});
