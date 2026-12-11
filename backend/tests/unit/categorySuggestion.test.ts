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
