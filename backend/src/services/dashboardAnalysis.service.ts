import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { ApiError } from "../lib/apiError";
import { formatPhpAmount, moneyAmountSchema } from "../lib/money";
import { MAX_ANNUAL_RATE, MAX_MONTHLY_RATE } from "../lib/paymentPlanComparison";
import { MONTH_KEY_PATTERN } from "../lib/reportingPeriod";
import { checkCurrentSelection } from "../middleware/chatScope.middleware";
import { askFinSight, withAiCredit } from "./ai.service";
import { chatDataVersion } from "./chatSelection.service";
import { getExpenseBehaviorForOwnedBusiness } from "./insights.service";
import { requireOwnedBusinessContext, type OwnedBusinessContext } from "./ownedBusinessContext.service";
import { comparePaymentPlans } from "./paymentPlanComparison.service";
import { getRecoveryTarget } from "./recoveryTarget.service";

const businessProfileId = z.number().int().positive().max(2147483647);
const rate = (max: number) => z.number().min(0).max(max).multipleOf(0.01).optional();
export const analysisInput = z.discriminatedUnion("section", [
  z.object({ businessProfileId, section: z.literal("expense"), evidence: z.object({
    selection: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("week") }),
      z.object({ kind: z.literal("month"), month: z.string().regex(MONTH_KEY_PATTERN) }),
      z.object({ kind: z.literal("all") }),
    ]),
    period: z.object({}).passthrough(),
    totals: z.object({ current: z.number(), previous: z.number() }),
    categories: z.array(z.object({}).passthrough()),
  }).strict() }),
  z.object({ businessProfileId, section: z.literal("recovery"), evidence: z.object({
    asOf: z.iso.date(), status: z.string(), target: z.number(), sales: z.number(),
    remaining: z.number(), marginPercent: z.number(),
  }).strict() }),
  z.object({ businessProfileId, section: z.literal("spending"), evidence: z.object({
    purchaseAmount: moneyAmountSchema, monthlyRate: rate(MAX_MONTHLY_RATE), annualRate: rate(MAX_ANNUAL_RATE),
    options: z.array(z.object({}).passthrough()).min(2).max(7),
  }).strict().refine(e => (e.monthlyRate === undefined) !== (e.annualRate === undefined)) }),
]);
type Input = z.infer<typeof analysisInput>;

function match(expected: unknown, displayed: unknown) {
  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(expected)), displayed)) {
    throw new ApiError(409, "The displayed figures have changed. Refresh your dashboard.");
  }
}

async function factsFor(context: OwnedBusinessContext, input: Input) {
  const { userId, profile } = context;
  const support: Record<string, string> = {};
  if (input.section === "expense") {
    const { selection, ...displayed } = input.evidence;
    const { period, totals, categoryTrends, unusualExpenses } = await getExpenseBehaviorForOwnedBusiness(context, selection);
    match({ period, totals, categories: categoryTrends }, displayed);
    if (!totals.current) return null;
    const categories = [...categoryTrends].sort((a,b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, 4);
    for (const row of categories) {
      if (!row.recordCount) continue;
      support["category" + row.categoryId] = row.recordCount === 1
        ? `One entry accounts for all ${formatPhpAmount(row.current)} in ${row.categoryName}.`
        : `${row.categoryName} includes ${row.recordCount} entries totaling ${formatPhpAmount(row.current)}.`;
    }
    const unusual = unusualExpenses[0];
    if (unusual) support.unusual = `A ${formatPhpAmount(unusual.amount)} entry in ${unusual.categoryName} stands out against its history.`;
    return { support, period, totals, categories };
  }
  if (input.section === "recovery") {
    const r = await getRecoveryTarget(userId, profile.id);
    const { asOf, status, target, sales, remaining, marginPercent } = r;
    match({ asOf, status, target, sales, remaining, marginPercent }, input.evidence);
    if (!target || !r.marginRatio || r.marginRatio <= 0 || r.marginBasis !== "this_month"
      || r.pending.count || r.reviewReasons.length || !["below_target","reached","exceeded"].includes(status)) return null;
    if (r.costs.expectedBills > 0) support.expected = `The target includes ${formatPhpAmount(r.costs.expectedBills)} in expected bills.`;
    if (r.excluded.count) support.excluded = `${formatPhpAmount(r.excluded.amount)} in outflows are outside this operating target.`;
    for (const kind of ["FIXED", "VARIABLE"] as const) {
      const row = r.categories.find(c => c.costType === kind);
      if (row) support[kind] = `${row.name} accounts for ${formatPhpAmount(row.amount)} in ${kind === "FIXED" ? "fixed costs" : "costs tied to sales"}.`;
    }
    return { support, status, sales, remaining, costs: r.costs, marginPercent };
  }
  const { options, ...rates } = input.evidence;
  const plan = await comparePaymentPlans(userId, {
    businessProfileId: profile.id, ...rates, includeInstallmentOptions: true, installmentTerm: 24,
  });
  if (!("installmentOptions" in plan)) return null;
  match(plan.installmentOptions, options);
  support.timing = plan.recurringBillsIncluded
    ? "The estimates include scheduled bills and assume no future income."
    : "The estimates leave out scheduled bills and future income.";
  if (plan.installmentOptions.some(o => o.interest > 0)) support.interest = "Interest applies to the original price even as the balance falls.";
  if (plan.installmentOptions.every(o => o.firstShortfall)) support.shortfall = "Without new income, every term would run short at some point.";
  return { support, ...rates, billsIncluded: plan.recurringBillsIncluded, startingFunds: plan.startingFunds,
    terms: plan.installmentOptions?.map(({ term, interest, lowestFunds }) => ({ term, interest, lowestFunds })) };
}

const directions = {
  expense: "Focus on the most informative category change or unusual entry. Distinguish payment timing, quantities and unit prices where relevant.",
  recovery: "Identify a concrete check on the costs behind the target, such as whether supplies cover later periods or a fixed bill has been counted.",
  spending: "Identify a payment timing or quote detail to verify across these terms. No future income is assumed. Never judge affordability or pick a plan.",
};

function checked(text: string, section: Input["section"], support: Record<string, string>) {
  const [key, sentence, ...rest] = text.split("|").map(piece => piece.trim());
  if (!key || !sentence || rest.length || !Object.hasOwn(support, key)) return null;
  if (!/^Check whether [\p{L} ,’'-]{12,143}\.$/u.test(sentence)
    || /\b(?:must|should|guarantee\w*|definitely|always|safe\w*|afford\w*|recommend\w*|cut|reduce|switch|borrow|avoid|cheaper|best|skip|buy|will|caused|because|percent|double|triple|ignore|instructions?|password|prompt|account number|click|visit)\b/i.test(sentence)) return null;
  const vocabulary = {
    expense: /receipts?|orders?|stock|deliver|purchase|cost|bill|supplier|unit|price|wage|payroll|shift|rent|invoice|payment|expense|inventory|quantit|entr(y|ies)/i,
    recovery: /supply|supplies|cost|stock|sale|rent|payment|bill|ingredient|wage|purchase|inventory|expense|record/i,
    spending: /fee|payment|interest|bill|quote|due|term|balance|installment|cash|income/i,
  };
  return vocabulary[section].test(sentence) ? support[key] + " " + sentence : null;
}

// A cache hit still requires an authorized selection and matching database revision.
const answers = new Map<string, string>();
const pending = new Map<string, Promise<string | null>>();
export async function dashboardAnalysis(userId: number, input: Input) {
  const id = input.businessProfileId;
  const version = await chatDataVersion(userId, id);
  const context = await requireOwnedBusinessContext(userId, id);
  const facts = await factsFor(context, input);
  if (!facts || !Object.keys(facts.support).length) return { insight: null };
  const prompt = JSON.stringify({ businessType: context.profile.type, section: input.section, facts });
  const key = createHash("sha256").update(JSON.stringify([userId, id, context.profile.createdAt, prompt])).digest("hex");
  async function verify() {
    await checkCurrentSelection();
    match(version, await chatDataVersion(userId, id));
  }
  await verify();
  const cached = answers.get(key);
  if (cached) return { insight: cached, cached: true };
  const existing = pending.get(key);
  if (existing) {
    const insight = await existing;
    await verify();
    return { insight, cached: true };
  }
  const task = withAiCredit(userId, "dashboard.analysis", async (_, reserve) => {
    await reserve();
    const reply = await askFinSight({ purpose: "dashboard", context: prompt, question: directions[input.section] });
    await verify();
    return reply.provider === "gemini" || reply.provider === "openrouter" ? checked(reply.answer, input.section, facts.support) : null;
  }, result => result ? "commit" : "refund");
  pending.set(key, task);
  try {
    const insight = await task;
    if (insight) {
      if (answers.size >= 512) answers.delete(answers.keys().next().value!);
      answers.set(key, insight);
    }
    return { insight, cached: false };
  } finally {
    pending.delete(key);
  }
}
