import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/lib/apiError";
import { EXPENSE_TAXONOMY, findExistingCategory, taxonomyKeyForName } from "../../src/lib/expenseTaxonomy";
import { createImportCategoriser } from "../../src/lib/importCategoriser";
import { categoriseReceiptLines, productClassOf } from "../../src/lib/itemCategoriser";
import { neighbourClassOf } from "../../src/lib/itemNeighbours";
import { TRAINING_LINES } from "../../src/lib/itemTrainingLines";
import { starterCategoriesFor } from "../../src/lib/starterCategories";
import { resolveCategorySuggestion } from "../../src/services/ai.service";
import { PLAN_LIMIT_REACHED } from "../../src/services/usage.service";
import baskets from "../helpers/categoryBusinessCases.json";
import phase4Names from "../helpers/phase4StarterNames.json";
import developmentCases from "../helpers/categoryDevelopment.json";
import blindCases from "../helpers/categoryBlind6.json";
import scenarioCases from "../helpers/categoryScenarios6.json";
import evaluation9 from "../helpers/categoryEvaluation9.json";
import evaluation8 from "../helpers/categoryEvaluation8.json";
import evaluation7 from "../helpers/categoryEvaluation7.json";
import validationCases from "../helpers/categoryValidation.json";
import purposeHoldout from "../helpers/purchasePurposeHoldout.json";
import { CHALLENGE_DEV, CHALLENGE_HOLDOUT } from "../helpers/categorisationChallenge";
import { CHALLENGE_2_DEV, CHALLENGE_2_HOLDOUT } from "../helpers/categorisationChallenge2";
import { HELD_OUT, TUNING } from "../helpers/categorisationLabels";
import { GAISANO_ROWS } from "../helpers/longReceiptFixtures";

const { categories, profile, reserve } = vi.hoisted(() => ({
  categories: vi.fn(), profile: vi.fn(), reserve: vi.fn(),
}));
vi.mock("../../src/config/prisma", () => ({
  prisma: { expenseCategory: { findMany: categories }, categoryRule: { findMany: async () => [] } },
}));
vi.mock("../../src/config/env", () => ({ env: {} }));
vi.mock("../../src/lib/ownership", () => ({ requireOwnedBusinessProfile: profile }));
vi.mock("../../src/lib/categoryHistory", async (original) => ({
  ...await original<typeof import("../../src/lib/categoryHistory")>(),
  loadConfirmedCategoryHistory: async () => [],
}));
vi.mock("../../src/services/usage.service", async (original) => ({
  ...await original<typeof import("../../src/services/usage.service")>(),
  reserveUsageNow: reserve,
}));

afterEach(() => vi.unstubAllGlobals());

type Label = string | null;
function tally() {
  return { correct: 0, wrong: 0, missed: 0, withheld: 0, falsePositive: 0 };
}
function score(counts: ReturnType<typeof tally>, expected: Label, actual: Label) {
  if (expected === null) counts[actual === null ? "withheld" : "falsePositive"]++;
  else if (actual === null) counts.missed++;
  else counts[actual === expected ? "correct" : "wrong"]++;
}

const canonical = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();
const development = [...TUNING, ...CHALLENGE_DEV, ...CHALLENGE_2_DEV];
const heldOut = [...HELD_OUT, ...CHALLENGE_HOLDOUT, ...CHALLENGE_2_HOLDOUT];
const seen = new Set([...Object.values(TRAINING_LINES).flat(), ...development.map(([name]) => name)].map(canonical));
const prior = new Set([...seen, ...heldOut.map(([name]) => canonical(name))]);

function key(name: string): string {
  const mapped = taxonomyKeyForName(name);
  if (!mapped) throw new Error("Unmapped prediction: " + name);
  return mapped;
}

interface EvaluationBasket {
  businessType: string;
  vendor: string | null;
  lines: { name: string; quantity: number; expected: string | null }[];
}

type List = readonly { name: string; description: string }[];

async function evaluate(basket: EvaluationBasket, selected: List) {
  const { businessType, vendor, lines } = basket;
  const available = selected
    .map(({ name, description }, i) => ({ id: i + 1, name, description }));
  categories.mockResolvedValue(available);
  profile.mockResolvedValue({ type: businessType });
  const importer = createImportCategoriser({ businessType, categories: available, history: [], rules: [] });
  const rows = [];
  for (const { name } of lines) {
    const csv = importer.decide(null, name, vendor);
    const before = reserve.mock.calls.length;
    const result = await resolveCategorySuggestion(1, 1, name, vendor ?? undefined, { includeReviewChoices: true });
    const choices = result.suggestion?.alternatives ?? result.alternatives ?? [];
    rows.push({
      csv: csv.source === "none" ? null : key(csv.name),
      confidence: csv.confidence,
      proposed: csv.isNew && csv.source !== "none",
      proposal: result.proposal?.categoryKey ?? null,
      manual: result.suggestion ? key(result.suggestion.categoryName) : null,
      choices: choices.map((choice) => key(choice.categoryName)),
      attemptedAI: reserve.mock.calls.length > before,
    });
  }
  return rows;
}

async function measureBasket(basket: EvaluationBasket, selected: List = starterCategoriesFor(basket.businessType)) {
  const { businessType, vendor, lines } = basket;
  const inputs = lines.map(({ name, quantity }) => ({ name, quantity }));
  const receipts = categoriseReceiptLines(inputs, { businessType, vendor });
  const control = categoriseReceiptLines(inputs, { businessType: null, vendor });
  const starter = await evaluate(basket, selected);
  const full = await evaluate(basket, EXPENSE_TAXONOMY);
  const categories = [...selected];
  const active = new Set(categories.map((c) => key(c.name)));
  expect(receipts).toHaveLength(lines.length);
  expect(control).toHaveLength(lines.length);
  return lines.map(({ name, expected }, i) => {
    if (expected !== null) expect(EXPENSE_TAXONOMY.some((c) => c.key === expected)).toBe(true);
    const a = starter[i]!, b = full[i]!, receipt = receipts[i];
    const existing = receipt && findExistingCategory(categories, receipt.key);
    return {
      businessType, expected, overlap: prior.has(canonical(name)), available: expected !== null && active.has(expected),
      receipt: receipt?.key ?? null, confidence: receipt?.confidence, unknown: control[i]?.key ?? null,
      existing: existing ? key(existing.name) : null, receiptProposed: !!receipt && !existing,
      csv: a.csv, csvFull: b.csv, proposed: a.proposed, csvConfidence: a.confidence,
      proposal: a.proposal, manual: a.manual, manualFull: b.manual, attemptedAI: a.attemptedAI, fullAI: b.attemptedAI,
      review: expected !== null && (a.manual === expected || a.choices.includes(expected)),
      anyChoice: a.manual !== null || a.choices.length > 0 || a.proposal !== null,
    };
  });
}

function checkBaseline(actual: ReturnType<typeof tally>, correct: number, wrong: number, falsePositive: number) {
  expect(actual.correct).toBeGreaterThanOrEqual(correct);
  expect(actual.wrong).toBeLessThanOrEqual(wrong);
  expect(actual.falsePositive).toBeLessThanOrEqual(falsePositive);
}

type SingleCase = EvaluationBasket["lines"][number] & Pick<EvaluationBasket, "businessType" | "vendor">;

async function evaluateBatch(label: string, cases: SingleCase[]) {
  const scores = { receipt: tally(), csv: tally(), manual: tally(), manualFull: tally() };
  const byConfidence = { medium: tally(), low: tally() };
  let available = 0, covered = 0, negativeChoices = 0, proposed = 0, correctProposals = 0;
  for (const { businessType, vendor, name, quantity, expected } of cases) {
    const [row] = await measureBasket({ businessType, vendor, lines: [{ name, quantity, expected }] });
    if (!row) throw new Error("Missing prediction");
    if (row.confidence) score(byConfidence[row.confidence], expected, row.receipt);
    for (const path of Object.keys(scores) as (keyof typeof scores)[]) score(scores[path], expected, row[path]);
    if (row.available) available++;
    if (row.proposal) proposed++;
    if (row.proposal && row.proposal === expected) correctProposals++;
    if (expected && (row.review || row.proposal === expected)) covered++;
    if (!expected && row.anyChoice) negativeChoices++;
    if (label === "DEVELOPMENT" && process.env.CATEGORY_BASELINE_DETAIL === "1"
        && (expected !== row.manual || expected !== row.receipt || expected !== row.csv)) {
      console.log("DEV_ERROR", JSON.stringify([businessType, name, expected, row.manual, row.receipt, row.csv, row.proposal, row.available]));
    }
  }
  const data = { scores, available, covered, negativeChoices, proposed, correctProposals, byConfidence };
  console.log(label, JSON.stringify(data));
  return data;
}

describe("category baseline", () => {
  it("scores product classes separately from the owner's expense categories", () => {
    const direct = tally(), combined = tally(), unseen = tally();
    let overlap = 0;
    for (const [name, expected] of heldOut) {
      const first = productClassOf(name);
      const best = first ?? neighbourClassOf(name);
      score(direct, expected, first);
      score(combined, expected, best);
      if (seen.has(canonical(name))) overlap++;
      else score(unseen, expected, best);
    }
    const recognised = GAISANO_ROWS.filter((row) => productClassOf(row[4]) !== null).length;
    console.log("PRODUCT_BASELINE", JSON.stringify({
      total: heldOut.length, unique: new Set(heldOut.map(([name]) => canonical(name))).size,
      overlap, direct, combined, unseen, transcribed: { recognised, total: GAISANO_ROWS.length },
    }));
    checkBaseline(direct, 588, 22, 2);
    checkBaseline(combined, 616, 23, 2);
    expect(recognised).toBe(GAISANO_ROWS.length);
  });

  it("preserves results for businesses that selected the original starter categories", async () => {
    vi.stubGlobal("fetch", vi.fn());
    reserve.mockRejectedValue(new ApiError(403, "Offline", { code: PLAN_LIMIT_REACHED }));
    const rows: Awaited<ReturnType<typeof measureBasket>> = [];
    const names: Record<string, string[]> = phase4Names;
    for (const basket of baskets) {
      const selected = names[basket.businessType]!.map((name) => ({ name, description: "" }));
      rows.push(...(await measureBasket(basket, selected)));
    }
    expect(fetch).not.toHaveBeenCalled();
    const scores = { receipt: tally(), existing: tally(), unknown: tally(), csv: tally(), csvFull: tally(), manual: tally(), manualFull: tally() };
    for (const row of rows) {
      for (const route of Object.keys(scores) as (keyof typeof scores)[]) score(scores[route], row.expected, row[route]);
    }
    const count = (predicate: (row: typeof rows[number]) => boolean) => rows.filter(predicate).length;
    const covered = count((r) => r.expected !== null && (r.review || r.proposal === r.expected));
    const proposals = tally();
    for (const row of rows.filter((r) => !r.available)) score(proposals, row.expected, row.proposal);
    console.log("CATEGORY_BASELINE", JSON.stringify({
      proposals, covered,
      scores, overlap: count((r) => r.overlap), available: count((r) => r.available),
      receiptProposed: count((r) => r.receiptProposed), reviewNoise: count((r) => !r.expected && r.anyChoice),
      proposed: count((r) => r.proposed), attemptedAI: count((r) => r.attemptedAI), fullAI: count((r) => r.fullAI),
      review: count((r) => r.expected !== null && r.review),
    }));
    if (process.env.CATEGORY_BASELINE_DETAIL === "1") console.log("CASE_RESULTS", JSON.stringify(rows));
    expect(rows).toHaveLength(74);
    expect(count((r) => r.expected === null)).toBe(6);
    checkBaseline(scores.receipt, 68, 0, 0);
    checkBaseline(scores.csv, 67, 1, 0);
    checkBaseline(scores.manual, 45, 1, 0);
    expect(count((r) => r.review)).toBeGreaterThanOrEqual(45);
    expect(count((r) => r.expected === null && r.anyChoice)).toBe(0);
    expect(covered).toBeGreaterThanOrEqual(66);
    checkBaseline(proposals, 21, 0, 0);
    expect(count((r) => r.available && r.proposal !== null)).toBe(0);
    checkBaseline(scores.existing, 45, 0, 0);
  });

  it("measures independently labelled single purchases without learning from the answers", async () => {
    vi.stubGlobal("fetch", vi.fn());
    reserve.mockRejectedValue(new ApiError(403, "Offline", { code: PLAN_LIMIT_REACHED }));
    const scores = { receipt: tally(), csv: tally(), manual: tally(), manualFull: tally() };
    let covered = 0, available = 0, negativeChoices = 0;
    for (const { businessType, vendor, name, quantity, expected } of purposeHoldout) {
      const [row] = await measureBasket({ businessType, vendor, lines: [{ name, quantity, expected }] });
      if (!row) throw new Error("Missing single-item result");
      for (const path of Object.keys(scores) as (keyof typeof scores)[]) score(scores[path], expected, row[path]);
      if (row.available) available++;
      if (expected && (row.review || row.proposal === expected)) covered++;
      if (!expected && row.anyChoice) negativeChoices++;
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(purposeHoldout).toHaveLength(42);
    expect(purposeHoldout.filter((line) => line.expected === null)).toHaveLength(6);
    console.log("PURPOSE_HOLDOUT", JSON.stringify({ scores, available, covered, negativeChoices }));
    checkBaseline(scores.receipt, 29, 7, 0);
    checkBaseline(scores.csv, 27, 9, 0);
    checkBaseline(scores.manual, 17, 5, 0);
    checkBaseline(scores.manualFull, 27, 5, 0);
    expect(covered).toBeGreaterThanOrEqual(27);
    expect(negativeChoices).toBe(0);
  });

  it("keeps development and validation purchases separate", () => {
    const known = new Set([...developmentCases, ...purposeHoldout, ...baskets.flatMap((b) => b.lines)]
      .map((line) => canonical(line.name)));
    const names = validationCases.map((line) => canonical(line.name));
    for (const type of new Set([...developmentCases, ...validationCases].map((row) => row.businessType))) {
      expect(starterCategoriesFor(type).length).toBeLessThanOrEqual(20);
    }
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((name) => known.has(name))).toHaveLength(0);
    expect(new Set(validationCases.map((line) => canonical(line.businessType))).size).toBeGreaterThanOrEqual(30);
    expect([...validationCases, ...developmentCases].filter((line) => line.expected).length).toBeGreaterThanOrEqual(500);
  });

  it("scores 2000 unseen purchases across four sectors with no owner history", async () => {
    vi.stubGlobal("fetch", vi.fn());
    reserve.mockRejectedValue(new ApiError(403, "Offline", { code: PLAN_LIMIT_REACHED }));
    const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const seenNames = new Set([...developmentCases, ...validationCases, ...purposeHoldout, ...blindCases, ...scenarioCases,
      ...evaluation7, ...evaluation8, ...baskets.flatMap((b) => b.lines)].map((item) => normalize(item.name)));
    for (const description of prior) seenNames.add(normalize(description));
    for (const row of evaluation9) {
      const name = normalize(row.name);
      expect(seenNames.has(name)).toBe(false);
      seenNames.add(name);
    }
    expect(evaluation9.filter((row) => row.expected !== null)).toHaveLength(2000);
    expect(evaluation9).toHaveLength(2177);
    const types = new Set(evaluation9.map((row) => row.businessType));
    expect(new Set([...types].map(normalize)).size).toBe(103);
    for (const type of types) expect(starterCategoriesFor(type).length).toBeLessThanOrEqual(20);
    const measured = await evaluateBatch("PHASE9", evaluation9);
    expect(fetch).not.toHaveBeenCalled();
    // Compare first-choice precision at potentially different suggestion counts.
    const { manual, receipt, csv } = measured.scores;
    expect(manual.correct).toBeGreaterThanOrEqual(526);
    expect(manual.wrong * 526).toBeLessThanOrEqual(manual.correct * 188);
    expect(manual.falsePositive).toBeLessThanOrEqual(13);
    checkBaseline(receipt, 904, 649, 19);
    checkBaseline(csv, 853, 748, 31);
    expect(measured.covered).toBeGreaterThanOrEqual(833);
    expect(measured.negativeChoices).toBeLessThanOrEqual(24);
  }, 600_000);

  it("scores 1000 unseen purchases across four sectors with no owner history", async () => {
    vi.stubGlobal("fetch", vi.fn());
    reserve.mockRejectedValue(new ApiError(403, "Offline", { code: PLAN_LIMIT_REACHED }));
    const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const seenNames = new Set([...developmentCases, ...validationCases, ...purposeHoldout, ...blindCases, ...scenarioCases,
      ...evaluation7, ...baskets.flatMap((b) => b.lines)].map((item) => normalize(item.name)));
    for (const description of prior) seenNames.add(normalize(description));
    for (const row of evaluation8) {
      const name = normalize(row.name);
      expect(seenNames.has(name)).toBe(false);
      seenNames.add(name);
    }
    expect(evaluation8.filter((row) => row.expected !== null)).toHaveLength(1000);
    expect(evaluation8).toHaveLength(1119);
    const types = new Set(evaluation8.map((row) => row.businessType));
    expect(new Set([...types].map(normalize)).size).toBe(80);
    for (const type of types) expect(starterCategoriesFor(type).length).toBeLessThanOrEqual(20);
    const measured = await evaluateBatch("PHASE8", evaluation8);
    expect(fetch).not.toHaveBeenCalled();
    checkBaseline(measured.scores.manual, 280, 104, 4);
    checkBaseline(measured.scores.receipt, 461, 297, 9);
    checkBaseline(measured.scores.csv, 419, 362, 13);
    expect(measured.covered).toBeGreaterThanOrEqual(431);
    expect(measured.negativeChoices).toBeLessThanOrEqual(11);
  }, 360_000);

  it("scores 500 unseen purchases with the same offline decision paths", async () => {
    vi.stubGlobal("fetch", vi.fn());
    reserve.mockRejectedValue(new ApiError(403, "Offline", { code: PLAN_LIMIT_REACHED }));
    const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const seenNames = new Set([...developmentCases, ...validationCases, ...purposeHoldout, ...blindCases, ...scenarioCases,
      ...baskets.flatMap((b) => b.lines)].map((item) => normalize(item.name)));
    for (const row of evaluation7) {
      const name = normalize(row.name);
      expect(seenNames.has(name)).toBe(false);
      seenNames.add(name);
    }
    expect(evaluation7.filter((row) => row.expected !== null)).toHaveLength(500);
    expect(evaluation7).toHaveLength(563);
    const types = new Set(evaluation7.map((row) => row.businessType));
    expect(new Set([...types].map(normalize)).size).toBe(56);
    for (const type of types) expect(starterCategoriesFor(type).length).toBeLessThanOrEqual(20);
    const result = await evaluateBatch("PHASE7", evaluation7);
    expect(fetch).not.toHaveBeenCalled();
    checkBaseline(result.scores.manual, 196, 49, 0);
    checkBaseline(result.scores.receipt, 300, 105, 6);
    checkBaseline(result.scores.csv, 278, 140, 6);
    expect(result.covered).toBeGreaterThanOrEqual(284);
    expect(result.negativeChoices).toBeLessThanOrEqual(5);
  }, 180_000);

  it("checks new independent purchases without reusing earlier descriptions", async () => {
    vi.stubGlobal("fetch", vi.fn());
    reserve.mockRejectedValue(new ApiError(403, "Offline", { code: PLAN_LIMIT_REACHED }));
    const fresh = [...blindCases, ...scenarioCases];
    const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const seenNames = new Set([...developmentCases, ...validationCases, ...purposeHoldout,
      ...baskets.flatMap((b) => b.lines)].map((item) => normalize(item.name)));
    for (const row of fresh) {
      const name = normalize(row.name);
      expect(seenNames.has(name)).toBe(false);
      seenNames.add(name);
    }
    const businesses = new Set(fresh.map((row) => normalize(row.businessType))).size;
    const purchases = fresh.filter((row) => row.expected !== null).length;
    console.log("FRESH_SAMPLE", JSON.stringify({ businesses, purchases, controls: fresh.length - purchases }));
    const result = await evaluateBatch("FRESH", fresh);
    expect(fetch).not.toHaveBeenCalled();
    expect(purchases).toBe(160);
    expect(fresh.length - purchases).toBe(33);
    expect(businesses).toBe(31);
    checkBaseline(result.scores.manual, 101, 9, 0);
    checkBaseline(result.scores.receipt, 129, 20, 8);
    checkBaseline(result.scores.csv, 121, 32, 8);
    expect(result.covered).toBeGreaterThanOrEqual(123);
    expect(result.negativeChoices).toBeLessThanOrEqual(5);
    expect(result.byConfidence.medium.falsePositive).toBeLessThanOrEqual(1);
  });

  it("preserves prior benchmark results with the current recommended categories", async () => {
    vi.stubGlobal("fetch", vi.fn());
    reserve.mockRejectedValue(new ApiError(403, "Offline", { code: PLAN_LIMIT_REACHED }));
    await evaluateBatch("DEVELOPMENT", developmentCases);
    const result = await evaluateBatch("VALIDATION", validationCases);
    expect(fetch).not.toHaveBeenCalled();
    // Keep separate limits for wrong suggestions and missed purchases.
    checkBaseline(result.scores.receipt, 376, 5, 0);
    checkBaseline(result.scores.csv, 360, 21, 0);
    checkBaseline(result.scores.manual, 304, 6, 0);
    checkBaseline(result.scores.manualFull, 356, 6, 0);
    expect(result.covered).toBeGreaterThanOrEqual(368);
    expect(result.negativeChoices).toBe(0);
    expect(result.available).toBeGreaterThanOrEqual(320);
  });

  it.each(["UHT FRESH MILK 1L", "DETERGENT POWDER 1KG"])("isolates the business type for %s", (name) => {
    const matches = baskets.flatMap(({ businessType, vendor, lines }) =>
      lines.filter((line) => line.name === name).map((line) => ({ ...line, businessType, vendor })));
    expect(matches).toHaveLength(2);
    expect(new Set(matches.map((m) => m.vendor)).size).toBe(1);
    expect(new Set(matches.map((m) => m.quantity)).size).toBe(1);
    expect(new Set(matches.map((m) => m.expected)).size).toBe(2);
    for (const { quantity, businessType, vendor, expected } of matches) {
      const [decision] = categoriseReceiptLines([{ name, quantity }], { businessType, vendor });
      expect(decision?.key).toBe(expected);
    }
  });
});
