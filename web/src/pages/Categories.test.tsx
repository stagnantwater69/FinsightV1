// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { Categories } from "./Categories";
import type { BusinessProfile, ExpenseCategory } from "../lib/types";

/**
 * Cost-behavior classification in category management — plan §5.2/§15
 * Phase 5. The field is optional everywhere: creating a category must never
 * be blocked on it, and an existing category can be reclassified inline
 * without a separate edit screen.
 */

const profile = { id: 1, name: "Sari-sari" } as unknown as BusinessProfile;

const categories: ExpenseCategory[] = [
  {
    id: 1,
    businessProfileId: 1,
    name: "Rent",
    description: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    costBehavior: "FIXED",
    costBehaviorSetBy: "finsight",
  },
];

const createCategory = vi.fn();
const updateCategory = vi.fn();
const refresh = vi.fn();
const ruleApi = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn() }));
let loadingError: string | null = null;
let categoryRows = categories;
let loading = false;

vi.mock("../context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({ selected: profile }),
}));

vi.mock("../context/ExpenseCategoryContext", () => ({
  useExpenseCategories: () => ({
    categories: categoryRows,
    loading,
    loadingError,
    createCategory,
    updateCategory,
    refresh,
  }),
}));

vi.mock("../lib/api", () => ({
  api: {
    get: vi.fn(async () => ({
      data: [
        { key: "rent", name: "Rent and Lease", group: "Operating Expenses", kind: "business", description: "" },
        { key: "store_supplies", name: "Store Supplies", group: "Business Supplies", kind: "business", description: "" },
        { key: "electricity", name: "Electricity", group: "Utilities", kind: "business", description: "" },
      ],
    })),
  },
}));
vi.mock("../lib/categoryRules", () => ({
  listCategoryRules: ruleApi.list,
  saveCategoryRules: ruleApi.save,
  deleteCategoryRule: vi.fn(),
}));

function renderPage() {
  return render(
    <MemoryRouter>
      <Categories />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  loadingError = null;
  categoryRows = categories;
  loading = false;
  refresh.mockReset();
  refresh.mockResolvedValue(undefined);
  createCategory.mockReset();
  createCategory.mockResolvedValue({ ...categories[0], id: 2, name: "New" });
  updateCategory.mockReset();
  updateCategory.mockResolvedValue({ ...categories[0], costBehavior: "VARIABLE" });
  ruleApi.list.mockReset().mockResolvedValue([]);
  ruleApi.save.mockReset();
});

describe("item-and-shop filing rules", () => {
  it("saves both explicitly entered descriptions for the selected shop and category", async () => {
    const user = userEvent.setup();
    ruleApi.save.mockResolvedValue([
      { id: 1, kind: "itemVendor", label: "Rice from Produce Market", categoryName: "Rent" },
      { id: 2, kind: "itemVendor", label: "Bigas from Produce Market", categoryName: "Rent" },
    ]);
    renderPage();
    await user.selectOptions(screen.getByLabelText("Rule for"), "itemVendor");
    await user.type(screen.getByLabelText(/^Item description$/), "Rice");
    await user.type(screen.getByLabelText(/^Shop name$/), "Produce Market");
    await user.type(screen.getByLabelText(/^Alternate item description/), "Bigas");
    await user.selectOptions(screen.getByLabelText(/^Category$/), "1");
    expect(ruleApi.save).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Add rule" }));
    expect(ruleApi.save).toHaveBeenCalledExactlyOnceWith(1, [
      { kind: "itemVendor", text: "Rice", vendor: "Produce Market", categoryId: 1 },
      { kind: "itemVendor", text: "Bigas", vendor: "Produce Market", categoryId: 1 },
    ]);
    expect(await screen.findByText("Bigas from Produce Market")).toBeVisible();
    expect(screen.getByText("Rice from Produce Market")).toBeVisible();
  });
});

/** Owners pick from FinSight's list; there is no name to type. */
async function chooseFromList(name: string) {
  const picker = document.querySelector<HTMLSelectElement>("#cat-name")!;
  await waitFor(() => expect(picker).toBeEnabled());
  await userEvent.selectOptions(picker, name);
}

describe("category error recovery", () => {
  it("shows a retryable load failure separately from a successful empty list", async () => {
    categoryRows = [];
    loadingError = "Could not load this business's categories";
    renderPage();
    expect(screen.getByRole("alert")).toHaveTextContent(loadingError);
    expect(screen.queryByText(/No categories yet/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry loading categories" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps the creation error separate from the category list's loading error", async () => {
    loadingError = "Category list unavailable";
    createCategory.mockRejectedValueOnce(new Error("A category with that name already exists"));
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "+ Add category" }));
    await chooseFromList("Rent and Lease");
    await userEvent.click(screen.getByRole("button", { name: "Add category" }));
    expect(await screen.findByText("A category with that name already exists")).toBeVisible();
    expect(screen.getByText(/Category list unavailable/)).toBeVisible();
    expect(document.querySelector("#cat-name")).toHaveValue("Rent and Lease");
  });

  it("reports an inline classification failure and restores the last known choice", async () => {
    updateCategory.mockRejectedValueOnce(new Error("Classification could not be saved"));
    renderPage();
    const select = screen.getAllByLabelText("Cost type for Rent")[0];
    await userEvent.selectOptions(select, "VARIABLE");
    expect(await screen.findByText("Classification could not be saved")).toBeVisible();
    expect(select).toHaveValue("FIXED");
    expect(select).toBeEnabled();
  });

  it("disables a classification only while saving and announces a successful save", async () => {
    let finish!: (value: unknown) => void;
    updateCategory.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    renderPage();
    const select = screen.getAllByLabelText("Cost type for Rent")[0];
    await userEvent.selectOptions(select, "VARIABLE");
    expect(select).toBeDisabled();
    await act(async () => finish({ ...categories[0], costBehavior: "VARIABLE", costBehaviorSetBy: "owner" }));
    await waitFor(() => expect(select).toBeEnabled());
    expect(screen.getByRole("status")).toHaveTextContent(/saved/i);
  });
});

describe("Categories — cost-behavior classification", () => {
  it("lets FinSight choose the cost type when the owner creates a category without one", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "+ Add category" }));

    await chooseFromList("Store Supplies");
    await userEvent.click(screen.getByRole("button", { name: "Add category" }));

    expect(createCategory).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Store Supplies", costBehavior: undefined }),
    );
  });

  it("sends the chosen cost behavior when the owner picks one on create", async () => {
    const { container } = renderPage();
    await userEvent.click(screen.getByRole("button", { name: "+ Add category" }));

    await chooseFromList("Electricity");
    // Scoped by id rather than label text: the create form's "Cost type"
    // label and each row's "Cost type for <name>" select both start with
    // the same words, so a text query would be ambiguous here.
    const select = container.querySelector<HTMLSelectElement>("#cat-cost-behavior")!;
    await userEvent.selectOptions(select, "FIXED");
    await userEvent.click(screen.getByRole("button", { name: "Add category" }));

    expect(createCategory).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Electricity", costBehavior: "FIXED" }),
    );
  });

  it("lets an existing category be reclassified inline, without a separate edit screen", async () => {
    renderPage();
    const selects = screen.getAllByLabelText("Cost type for Rent");
    // Rendered once for the desktop table cell and once for the mobile row —
    // both wired the same way, so acting on either is a valid user action.
    expect(selects.length).toBeGreaterThanOrEqual(1);

    await userEvent.selectOptions(selects[0]!, "VARIABLE");

    expect(updateCategory).toHaveBeenCalledWith(1, { costBehavior: "VARIABLE" });
  });

  it("can leave an existing category undetermined", async () => {
    renderPage();
    await userEvent.selectOptions(screen.getAllByLabelText("Cost type for Rent")[0]!, "UNCLASSIFIED");
    expect(updateCategory).toHaveBeenCalledWith(1, { costBehavior: "UNCLASSIFIED" });
  });

  it("offers an explicit Undetermined choice and identifies automatic cost types", () => {
    renderPage();
    const select = screen.getAllByLabelText("Cost type for Rent")[0]!;
    expect([...select.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Fixed", "Variable", "Undetermined"]);
    expect(screen.getByText(/usually stay about the same/i)).toBeVisible();
    expect(screen.getByText(/usually rise as you sell more/i)).toBeVisible();
    expect(screen.getAllByText("Set by FinSight").length).toBeGreaterThanOrEqual(1);
  });
});

describe("Categories — FinSight's list", () => {
  it("adds from the list under report groups, with no name to type", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "+ Add category" }));
    const picker = document.querySelector<HTMLSelectElement>("#cat-name")!;
    await waitFor(() => expect(picker).toBeEnabled());
    expect(picker.tagName).toBe("SELECT");
    expect([...picker.querySelectorAll("optgroup")].map((group) => group.label)).toEqual(["Operating Expenses", "Business Supplies", "Utilities"]);
    expect(screen.queryByPlaceholderText(/e\.g\. Rent/)).not.toBeInTheDocument();
  });
});
