import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { categories, history, rules, reserveUsage, settleUsage } = vi.hoisted(() => ({
  categories: vi.fn(),
  history: vi.fn(),
  rules: vi.fn(),
  reserveUsage: vi.fn(),
  settleUsage: vi.fn(),
}));

vi.mock("../../src/config/prisma", () => ({
  prisma: { expenseCategory: { findMany: categories }, categoryRule: { findMany: rules } },
}));
vi.mock("../../src/config/env", () => ({
  env: { GOOGLE_GEMINI_API_KEY: "gemini-test", OPENROUTER_API_KEY: "openrouter-test" },
}));
vi.mock("../../src/lib/ownership", () => ({ requireOwnedBusinessProfile: vi.fn(async () => ({ type: "Carinderia" })) }));
vi.mock("../../src/lib/categoryHistory", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/lib/categoryHistory")>(),
  loadConfirmedCategoryHistory: history,
}));
vi.mock("../../src/services/usage.service", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/services/usage.service")>(),
  reserveUsageNow: reserveUsage,
  settleUsageNow: settleUsage,
}));

import { resolveCategorySuggestion } from "../../src/services/ai.service";

const ingredients = { categoryId: 1, categoryName: "Ingredients" };
const meals = { categoryId: 2, categoryName: "Staff Meals" };

function saved(category: typeof ingredients, vendor = "Market A") {
  return { ...category, vendor, description: "ZX-9 kit" };
}

function providerReply(payload: unknown) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
  }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
  categories.mockResolvedValue([
    { id: 1, name: ingredients.categoryName, description: "Items used to prepare menu dishes" },
    { id: 2, name: meals.categoryName, description: "Food purchased for staff" },
    { id: 3, name: "Uncategorised", description: null },
  ]);
  history.mockResolvedValue([]);
  rules.mockResolvedValue([]);
  reserveUsage.mockResolvedValue({ id: 7 });
  settleUsage.mockResolvedValue(true);
});

afterEach(() => vi.unstubAllGlobals());

describe("expense category suggestions", () => {
  it.each(["Woven fabric for resale and for production", "Cotton fabric for making bags and for resale"])(
    "asks which use applies to %s before suggesting a category", async (name) => {
      categories.mockResolvedValue([{ id: 4, name: "Raw Materials" }, { id: 8, name: "Inventory" }]);
      const result = await resolveCategorySuggestion(1, 1, name);
      expect(result).toMatchObject({ suggestion: null, clarification: "purchasePurpose" });
      expect(result.alternatives?.map((c) => c.categoryId).sort()).toEqual([4, 8]);
      expect(reserveUsage).not.toHaveBeenCalled();
    },
  );

  it("keeps a family's Cebuano medical expense for review without calling a provider", async () => {
    categories.mockResolvedValue([{ id: 4, name: "Healthcare" }, { id: 5, name: "Inventory" }]);
    const result = await resolveCategorySuggestion(1, 1, "Tambal sa akong mama");
    expect(result.suggestion).toBeNull();
    expect(result.alternatives?.map((c) => c.categoryId)).toEqual([4]);
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("asks whether a single cleaning product is for resale or use on site", async () => {
    categories.mockResolvedValue([{ id: 4, name: "Store Supplies" }, { id: 5, name: "Inventory" }]);
    const result = await resolveCategorySuggestion(1, 1, "Floor detergent for resale and for shop cleaning");
    expect(result.suggestion).toBeNull();
    expect(result.clarification).toBe("purchasePurpose");
    expect(result.alternatives?.map((choice) => choice.categoryId).sort()).toEqual([4, 5]);
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("keeps a semantic disagreement for review without sending it to a provider", async () => {
    categories.mockResolvedValue([{ id: 4, name: "Ingredients" }, { id: 5, name: "Packaging Materials" }]);
    const result = await resolveCategorySuggestion(1, 1, "Tala roasted chicken pouch 100pc");
    expect(result.suggestion).toBeNull();
    expect(result.clarification).toBe("purchasePurpose");
    expect(result.alternatives?.map((choice) => choice.categoryId).sort()).toEqual([4, 5]);
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("offers an existing category for an unfamiliar permit description without AI usage", async () => {
    categories.mockResolvedValue([{ id: 7, name: "Licenses & Permits" }]);
    const result = await resolveCategorySuggestion(1, 1, "Midyear renewal sa lisensya para sa cafe");
    expect(result.suggestion?.categoryId).toBe(7);
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("asks about an unfamiliar variant when local history and business use differ", async () => {
    categories.mockResolvedValue([{ id: 1, name: "Ingredients" }, { id: 2, name: "Retail shelf" }]);
    history.mockResolvedValue(["mango", "vanilla", "peach"].map((flavor) => ({
      description: "IslaMix " + flavor + " syrup 1L", categoryId: 2, categoryName: "Retail shelf", vendor: "Market A",
    })));
    const result = await resolveCategorySuggestion(1, 1, "IslaMix caramel syrup 250ml", "Market A");
    expect(result.suggestion).toBeNull();
    expect(result.clarification).toBe("purchasePurpose");
    expect(result.alternatives?.map((c) => c.categoryId)).toEqual([2, 1]);
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("keeps a broad equipment fallback unselected when proposing a dedicated furniture category", async () => {
    categories.mockResolvedValue([{ id: 7, name: "Equipment", description: null }]);
    const result = await resolveCategorySuggestion(1, 1, "Office chair");
    expect(result.suggestion).toBeNull();
    expect(result.proposal?.categoryKey).toBe("furniture");
    expect(result.alternatives?.map((choice) => choice.categoryId)).toEqual([7]);
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("does not send non-purchase collection entries to a provider", async () => {
    expect(await resolveCategorySuggestion(1, 1, "COD remittance")).toEqual({ suggestion: null });
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("asks for the intended use when the business profile cannot distinguish ingredients and stock", async () => {
    categories.mockResolvedValue([
      { id: 1, name: "Inventory", description: null },
      { id: 2, name: "Ingredients", description: null },
    ]);
    const result = await resolveCategorySuggestion(1, 1, "Bottled soda 350ml");
    expect(result.suggestion).toBeNull();
    expect(result.clarification).toBe("purchasePurpose");
    expect(result.alternatives?.map((choice) => choice.categoryId)).toEqual([1, 2]);
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("keeps a low-confidence household purchase for review instead of spending a credit to override it", async () => {
    categories.mockResolvedValue([
      { id: 1, name: "Inventory", description: null },
      { id: 2, name: "Groceries", description: null },
    ]);
    const result = await resolveCategorySuggestion(1, 1, "Fresh milk for home", "Food Wholesale");
    expect(result.suggestion).toBeNull();
    expect(result.alternatives).toMatchObject([{ categoryId: 2 }]);
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("asks about a lone shop purchase when stock and staff meals are both available", async () => {
    categories.mockResolvedValue([
      { id: 1, name: "Inventory", description: null },
      { id: 2, name: "Business Meals", description: null },
    ]);
    const result = await resolveCategorySuggestion(1, 1, "Coke 330ml");
    expect(result.clarification).toBe("purchasePurpose");
    expect(result.suggestion).toBeNull();
    expect(result.alternatives?.map((choice) => choice.categoryId)).toEqual([1, 2]);
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("prefers three recent matching corrections at the same shop and retains the older option", async () => {
    history.mockResolvedValue([saved(meals), saved(meals), saved(meals), saved(ingredients)]);
    const result = await resolveCategorySuggestion(1, 1, "ZX-9 kit", "Market A");
    expect(result.suggestion).toMatchObject({ ...meals, source: "history", alternatives: [expect.objectContaining(ingredients)] });
    expect(result.ruleOffer).toBeUndefined();
    expect(result.clarification).toBeUndefined();
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("keeps recent disagreement and other vendors separate from consistent corrections", async () => {
    history.mockResolvedValue([saved(ingredients), saved(meals), saved(meals), saved(meals)]);
    expect((await resolveCategorySuggestion(1, 1, "ZX-9 kit", "Market A")).clarification).toBe("purchasePurpose");
    history.mockResolvedValue([saved(meals), saved(meals), saved(meals), saved(ingredients, "Market B")]);
    expect((await resolveCategorySuggestion(1, 1, "ZX-9 kit", "Market C")).clarification).toBe("purchasePurpose");
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("leaves a reference code alone even with equipment available and AI credits remaining", async () => {
    categories.mockResolvedValue([{ id: 9, name: "Equipment", description: null }]);
    expect(await resolveCategorySuggestion(1, 1, "REF NO. 549132", "Gross Wholesale")).toEqual({ suggestion: null });
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("offers an explicit first category even before the business has any categories", async () => {
    categories.mockResolvedValue([]);
    const result = await resolveCategorySuggestion(1, 1, "Water bill commercial");
    expect(result).toEqual({
      suggestion: null,
      proposal: { categoryKey: "water", categoryName: "Water Expenses", reason: "Water bills and water supply." },
    });
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("keeps the broader category usable alongside a more specific proposal", async () => {
    categories.mockResolvedValue([{ id: 4, name: "Utilities", description: null }]);
    expect(await resolveCategorySuggestion(1, 1, "Water bill commercial")).toMatchObject({
      suggestion: { categoryId: 4, categoryName: "Utilities" },
      proposal: { categoryKey: "water", categoryName: "Water Expenses" },
    });
    const legacy = await resolveCategorySuggestion(1, 1, "Water bill commercial", undefined, { includeReviewChoices: false });
    expect(legacy.suggestion?.categoryId).toBe(4);
    expect(legacy.proposal).toBeUndefined();
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("uses an equivalent owner category and respects a saved correction on a repeated purchase", async () => {
    const water = { id: 4, name: "Water Utility", description: null };
    categories.mockResolvedValue([water, { id: 5, name: "Workshop bills", description: null }]);
    const alias = await resolveCategorySuggestion(1, 1, "Water bill commercial");
    expect(alias.suggestion?.categoryId).toBe(4);
    expect(alias.proposal).toBeUndefined();
    categories.mockResolvedValue([{ id: 5, name: "Workshop bills", description: null }]);
    history.mockResolvedValue([{ description: "Water bill commercial", vendor: "Water Co", categoryId: 5, categoryName: "Workshop bills" }]);
    const correction = await resolveCategorySuggestion(1, 1, "Water bill commercial", "Water Co");
    expect(correction.suggestion).toMatchObject({ categoryId: 5, source: "history" });
    expect(correction.proposal).toBeUndefined();
    rules.mockResolvedValue([{ kind: "vendor", matchKey: "water co", categoryId: 5, category: { name: "Workshop bills" } }]);
    const rule = await resolveCategorySuggestion(1, 1, "Water bill commercial", "Water Co");
    expect(rule.suggestion?.source).toBe("rule");
    expect(rule.proposal).toBeUndefined();
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("uses local business evidence without asking a provider to invent a category", async () => {
    const result = await resolveCategorySuggestion(1, 1, "Monthly bookkeeping fee");
    expect(result.suggestion).toBeNull();
    expect(result.proposal).toMatchObject({ categoryKey: "professional_services", categoryName: "Professional Services" });
    expect(result.proposal?.reason).not.toMatch(/scanned receipt/i);
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it.each(["Reference No. 89910", "REF #728219", "Loan interest", "Fresh milk for staff and for resale", "Personal groceries"])(
    "does not create a proposal for weak, ambiguous, personal or reference-only text %s", async (description) => {
      categories.mockResolvedValue([]);
      expect(await resolveCategorySuggestion(1, 1, description)).toEqual({ suggestion: null });
      expect(reserveUsage).not.toHaveBeenCalled();
    },
  );

  it("asks the owner to choose between conflicting purposes without spending an AI credit", async () => {
    categories.mockResolvedValue([
      { id: 1, name: "Inventory", description: null },
      { id: 2, name: "Business Meals", description: null },
    ]);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await resolveCategorySuggestion(1, 1, "Fresh milk for staff and for resale");
    expect(result).toMatchObject({ suggestion: null, clarification: "purchasePurpose" });
    expect(result.alternatives).toEqual(expect.arrayContaining([
      expect.objectContaining({ categoryId: 1, categoryName: "Inventory" }),
      expect.objectContaining({ categoryId: 2, categoryName: "Business Meals" }),
    ]));
    expect(reserveUsage).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses a carinderia's ingredients and staff meal categories without spending an AI credit", async () => {
    categories.mockResolvedValue([
      { id: 1, name: "Ingredients", description: null },
      { id: 2, name: "Business Meals", description: null },
    ]);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await resolveCategorySuggestion(1, 1, "Fresh milk for staff")).toMatchObject({
      suggestion: { categoryId: 2, categoryName: "Business Meals", source: "local" },
    });
    expect(await resolveCategorySuggestion(1, 1, "Fresh milk")).toMatchObject({
      suggestion: { ...ingredients, source: "local" },
    });
    expect(reserveUsage).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes the business type and category definitions and uses the matching category ID", async () => {
    const fetchMock = providerReply({ kind: "pick", categoryId: 2 });

    expect(await resolveCategorySuggestion(1, 1, "ZX-9 kit for staff", "Market A")).toMatchObject({
      suggestion: { ...meals, source: "ai", reason: "Food purchased for staff" },
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(JSON.parse(body.contents[0].parts[0].text)).toEqual({
      businessType: "Carinderia", description: "ZX-9 kit for staff", vendor: "Market A",
      categories: [
        { id: 1, name: ingredients.categoryName, description: "Items used to prepare menu dishes" },
        { id: 2, name: meals.categoryName, description: "Food purchased for staff" },
      ],
    });
    expect(settleUsage).toHaveBeenCalledWith(7, "commit", "answered");
  });

  it("drops out-of-scope IDs and keeps a valid model option unselected", async () => {
    providerReply({ kind: "consider", categoryIds: [99, 1] });

    expect(await resolveCategorySuggestion(1, 1, "ZX-9 kit")).toEqual({
      suggestion: null,
      alternatives: [{ ...ingredients, reason: "Items used to prepare menu dishes" }],
    });
    expect(settleUsage).toHaveBeenCalledWith(7, "commit", "answered");
  });

  it("refunds an answer consisting only of an ineligible ID", async () => {
    providerReply({ kind: "pick", categoryId: 3 });

    expect(await resolveCategorySuggestion(1, 1, "ZX-9 kit")).toEqual({ suggestion: null });
    expect(settleUsage).toHaveBeenCalledWith(7, "refund", "local-fallback");
  });

  it("refunds model alternatives that legacy callers cannot review", async () => {
    providerReply({ kind: "consider", categoryIds: [1, 2] });

    expect(await resolveCategorySuggestion(1, 1, "ZX-9 kit", undefined, { includeReviewChoices: false }))
      .toEqual({ suggestion: null });
    expect(settleUsage).toHaveBeenCalledWith(7, "refund", "local-fallback");
  });

  it.each(["Market A", undefined])("shows conflicting history as choices without asking the model (vendor %s)", async (vendor) => {
    history.mockResolvedValue([saved(ingredients), saved(meals)]);

    expect(await resolveCategorySuggestion(1, 1, "ZX-9 kit", vendor)).toEqual({
      suggestion: null,
      clarification: "purchasePurpose",
      alternatives: [
        { ...ingredients, reason: "Items used to prepare menu dishes" },
        { ...meals, reason: "Food purchased for staff" },
      ],
    });
    expect(reserveUsage).not.toHaveBeenCalled();
  });

  it("offers a rule only after repeated agreement for this item and vendor", async () => {
    history.mockResolvedValue([saved(ingredients), saved(meals, "Market B"), saved(ingredients, " market  a ")]);

    expect(await resolveCategorySuggestion(1, 1, "zx-9 KIT", "Market A")).toMatchObject({
      suggestion: { ...ingredients, source: "history" },
      ruleOffer: ingredients,
    });
    rules.mockResolvedValue([{ kind: "vendor", matchKey: "market a", categoryId: 2, category: { name: meals.categoryName } }]);
    expect(await resolveCategorySuggestion(1, 1, "ZX-9 kit", "Market A")).toEqual({
      suggestion: { ...meals, source: "rule", reason: "Matches a category rule you set.", alternatives: [] },
    });
    expect(reserveUsage).not.toHaveBeenCalled();
  });
});
