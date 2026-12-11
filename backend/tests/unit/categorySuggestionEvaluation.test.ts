import { readFileSync, writeFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { ruleMatchKey } from "../../src/lib/categoryRules";
import * as ai from "../../src/services/ai.service";

const state = vi.hoisted(() => ({
  profileId: 0,
  ownerId: 1,
  businessType: "",
  categories: vi.fn(),
  rules: vi.fn(),
  history: vi.fn(),
}));

vi.mock("../../src/config/prisma", () => ({
  prisma: {
    expenseCategory: { findMany: state.categories },
    categoryRule: { findMany: state.rules },
    expenseRecord: { findMany: state.history },
  },
}));
vi.mock("../../src/config/env", () => ({ env: { GOOGLE_GEMINI_API_KEY: "fixture-key" } }));
vi.mock("../../src/lib/ownership", () => ({
  requireOwnedBusinessProfile: async (ownerId: number, profileId: number) => {
    expect([ownerId, profileId]).toEqual([state.ownerId, state.profileId]);
    return { type: state.businessType };
  },
}));
vi.mock("../../src/lib/aiTokenUsage", () => ({ recordGeminiUsage: vi.fn() }));
vi.mock("../../src/services/usage.service", () => ({
  PLAN_LIMIT_REACHED: "PLAN_LIMIT_REACHED",
  reserveUsageNow: async () => ({ id: 1 }),
  settleUsageNow: async () => true,
}));

const key = z.number().int().positive();
const cohort = z.enum(["rule", "repeat", "wording-variant", "purpose-conflict", "new-purchase", "unspecified"]);
const ruleFields = { description: z.string().trim().min(1).max(255), categoryId: key };
const profileSchema = z.object({
  id: key,
  businessType: z.string().trim().min(1).max(100),
  categories: z.array(z.object({
    id: key,
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(255).nullish(),
  })).min(1),
  rules: z.array(z.discriminatedUnion("kind", [
    z.object({ ...ruleFields, kind: z.literal("item") }),
    z.object({ ...ruleFields, kind: z.literal("vendor") }),
    z.object({ ...ruleFields, kind: z.literal("itemVendor"), vendor: z.string().trim().min(1).max(150) }),
  ])).default([]),
  expenses: z.array(z.object({
    sequence: key,
    description: z.string().trim().min(1).max(255),
    vendor: z.string().trim().min(1).max(150).nullish(),
    categoryId: key,
    cohort: cohort.default("unspecified"),
    evaluate: z.boolean().default(true),
  })).min(1),
});

const fixtureSchema = z.object({
  provenance: z.enum(["synthetic", "anonymized-owner-reviewed"]),
  profiles: z.array(profileSchema).min(1),
}).superRefine(({ profiles }, ctx) => {
  const profileIds = new Set<number>();
  for (const [index, profile] of profiles.entries()) {
    const issue = (message: string) => ctx.addIssue({ code: "custom", path: ["profiles", index], message });
    if (profileIds.has(profile.id)) issue("Profile IDs must be unique.");
    profileIds.add(profile.id);
    const categories = new Set(profile.categories.map(({ id }) => id));
    if (categories.size !== profile.categories.length) issue("Category IDs must be unique within each profile.");
    if ([...profile.rules, ...profile.expenses].some(({ categoryId }) => !categories.has(categoryId))) {
      issue("Every category reference must belong to this profile.");
    }
    if (profile.expenses.some((row, i) => i > 0 && row.sequence <= profile.expenses[i - 1]!.sequence)) {
      issue("Expense sequence numbers must increase in owner review order.");
    }
  }
  if (!profiles.some((profile) => profile.expenses.some(({ evaluate }) => evaluate))) {
    ctx.addIssue({ code: "custom", message: "At least one expense must be marked for evaluation." });
  }
});

type Pick = { categoryId: number };
type ReviewResult = { suggestion: (Pick & { alternatives?: Pick[] }) | null; alternatives?: Pick[] };
type ResolveChoices = (userId: number, profileId: number, description: string, vendor?: string) => Promise<ReviewResult>;

function scoreTotals() {
  return {
    total: 0,
    correctFirst: 0,
    wrongFirst: 0,
    correctInFirstTwo: 0,
    correctOffered: 0,
    choicesOnly: 0,
    noSuggestion: 0,
    modelCalls: 0,
  };
}

function count(results: ReturnType<typeof scoreTotals>, result: ReviewResult, expected: number, modelCalls: number) {
  const { suggestion } = result;
  const choices = [suggestion, ...(suggestion?.alternatives ?? result.alternatives ?? [])]
    .filter((pick): pick is Pick => pick !== null)
    .map(({ categoryId }) => categoryId);
  const offered = choices.includes(expected);

  results.total += 1;
  if (suggestion?.categoryId === expected) results.correctFirst += 1;
  if (suggestion && suggestion.categoryId !== expected) results.wrongFirst += 1;
  if (choices.slice(0, 2).includes(expected)) results.correctInFirstTwo += 1;
  if (offered) results.correctOffered += 1;
  if (!suggestion && choices.length > 0) results.choicesOnly += 1;
  if (choices.length === 0) results.noSuggestion += 1;
  results.modelCalls += modelCalls;
  return offered;
}

it("replays reviewed expenses without database, network, or future history", async () => {
  const filename = process.env.FINSIGHT_CATEGORY_EVAL_FIXTURES ?? "tests/fixtures/category-suggestions.synthetic.json";
  let fixture: unknown;
  try {
    fixture = JSON.parse(readFileSync(filename, "utf8"));
  } catch {
    throw new Error("Could not read a JSON category-suggestion fixture.");
  }
  const { provenance, profiles } = fixtureSchema.parse(fixture);

  // Resolve dynamically so this same harness runs against the earlier revision.
  const resolve = Reflect.get(ai, "resolveCategorySuggestion") as ResolveChoices | undefined;
  const model = vi.fn(async () => new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text: resolve ? '{"kind":"none"}' : "NONE" }] } }],
  }), { status: 200 }));
  vi.stubGlobal("fetch", model);

  try {
    const totals = scoreTotals();
    const cohorts = new Map<string, typeof totals>();
    const misses: { profile: number; sequence: number; cohort: string }[] = [];
    for (const [index, profile] of profiles.entries()) {
      state.profileId = profile.id;
      state.businessType = profile.businessType;
      const categories = new Map(profile.categories.map((category) => [category.id, category]));
      state.categories.mockImplementation(async (query: { where: { businessProfileId: number } }) => {
        expect(query.where.businessProfileId).toBe(profile.id);
        return profile.categories.map((category) => ({ ...category, description: category.description ?? null }));
      });
      state.rules.mockImplementation(async (query: { where: { businessProfileId: number } }) => {
        expect(query.where.businessProfileId).toBe(profile.id);
        return profile.rules.map((rule) => ({
          kind: rule.kind,
          matchKey: rule.kind === "itemVendor"
            ? ruleMatchKey(rule.kind, rule.description, rule.vendor)
            : ruleMatchKey(rule.kind, rule.description),
          categoryId: rule.categoryId,
          category: categories.get(rule.categoryId)!,
        }));
      });

      const earlier: { description: string; vendor: string | null; categoryId: number; category: { name: string } }[] = [];
      state.history.mockImplementation(async (query: { where: { businessProfileId: number }; take: number }) => {
        expect(query.where.businessProfileId).toBe(profile.id);
        return earlier.slice(-query.take).reverse();
      });
      for (const row of profile.expenses) {
        if (row.evaluate) {
          const input = [state.ownerId, profile.id, row.description, row.vendor ?? undefined] as const;
          const previousCalls = model.mock.calls.length;
          const result = resolve ? await resolve(...input) : { suggestion: await ai.suggestCategoryForDescription(...input) };
          const modelCalls = model.mock.calls.length - previousCalls;
          const section = cohorts.get(row.cohort) ?? scoreTotals();
          cohorts.set(row.cohort, section);
          count(section, result, row.categoryId, modelCalls);
          if (!count(totals, result, row.categoryId, modelCalls)) {
            misses.push({ profile: index + 1, sequence: row.sequence, cohort: row.cohort });
          }
        }
        // Only reviewed history from before the current row is visible to the service.
        earlier.push({
          description: row.description,
          vendor: row.vendor ?? null,
          categoryId: row.categoryId,
          category: categories.get(row.categoryId)!,
        });
      }
    }

    expect(totals.total).toBeGreaterThan(0);
    const report = {
      engine: resolve ? "review-choices" : "earlier-suggestion",
      provenance,
      model: "mocked-abstention",
      totals,
      cohorts: Object.fromEntries(cohorts),
      misses,
    };
    const reportPath = process.env.FINSIGHT_CATEGORY_EVAL_REPORT;
    if (reportPath) writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n", "utf8");
    if (process.env.npm_lifecycle_event === "evaluate:category-suggestions") {
      console.log(JSON.stringify(report, null, 2));
    }
  } finally {
    vi.unstubAllGlobals();
  }
}, 120_000);
