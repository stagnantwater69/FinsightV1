import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { ApiError } from "../lib/apiError";
import { moneyAmountSchema } from "../lib/money";
import { MAX_ANNUAL_RATE, MAX_MONTHLY_RATE } from "../lib/paymentPlanComparison";
import { MONTH_KEY_PATTERN } from "../lib/reportingPeriod";
import { checkCurrentSelection } from "../middleware/chatScope.middleware";
import { askFinSight, withAiCredit } from "./ai.service";
import { expenseEvidence, recoveryEvidence, type Evidence } from "./dashboardEvidence";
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
  if (input.section === "expense") {
    const { selection, ...displayed } = input.evidence;
    const data = await getExpenseBehaviorForOwnedBusiness(context, selection, undefined, { includeComparisonCounts: true });
    match({ period: data.period, totals: data.totals, categories: data.categoryTrends }, displayed);
    return data.totals.current ? expenseEvidence(data) : null;
  }
  if (input.section === "recovery") {
    const data = await getRecoveryTarget(userId, profile.id, 3, { includeAnalysisBasis: true });
    const { asOf, status, target, sales, remaining, marginPercent } = data;
    match({ asOf, status, target, sales, remaining, marginPercent }, input.evidence);
    return recoveryEvidence(data);
  }
  const support: Record<string, string> = {};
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
  expense: "Choose the evidence that best explains the largest change. Prefer a standout entry, or a change in entry count versus average size. Ask about a specific way to verify it, such as split receipts or a restock covering several periods. Entries are not units or orders. Do not infer a price change or waste.",
  recovery: "Choose the most useful explanation for this break-even result. Prefer a stock timing warning or expected bill, a change in the share kept, then a conditional sales pace. Check the selected assumption against the relevant stock, bill or opening schedule. Never present pace as a forecast.",
  spending: "Identify a payment timing or quote detail to verify across these terms. No future income is assumed. Never judge affordability or pick a plan.",
};

function checked(text: string, section: Input["section"], support: Record<string, Evidence | string>) {
  const [key, sentence, ...rest] = text.split("|").map(piece => piece.trim());
  if (!key || !sentence || rest.length || !Object.hasOwn(support, key)) return null;
  if (!/^Check whether [\p{L} ,’'-]{12,143}\.$/u.test(sentence)
    || /\b(?:must|should|guarantee\w*|definitely|always|safe\w*|afford\w*|recommend\w*|cut|reduce|switch|borrow|avoid|cheaper|best|skip|buy|will|caused|because|percent|double|triple|ignore|instructions?|password|prompt|account number|click|visit)\b/i.test(sentence)) return null;
  const vocabulary = {
    expense: /receipts?|orders?|stock|deliver|purchase|cost|bill|supplier|unit|price|wage|payroll|shift|rent|invoice|payment|expense|inventory|quantit|entr(y|ies)/i,
    recovery: /supply|supplies|cost|stock|sale|rent|payment|bill|ingredient|wage|purchase|inventory|expense|record/i,
    spending: /fee|payment|interest|bill|quote|due|term|balance|installment|cash|income/i,
  };
  const evidence = support[key];
  if (!evidence) return null;
  if (typeof evidence === "string") return vocabulary[section].test(sentence) ? { insight: evidence + " " + sentence } : null;
  const subject: Record<string, RegExp> = {
    pace: /open|schedule|trading day|holiday|closed|closure/i,
    expected: /bill|due|paid|payment|invoice/i,
    margin: /suppl|ingredient|stock|cost|sale|inventory|purchase/i,
    stock: /stock|suppl|purchase|inventory|deliver/i,
    peak: /day|date|together|batch/i,
    goal: /goal|sale|cost|profit|suppl/i,
    history: /record|entr(y|ies)|receipt|log/i,
    fixed: /bill|rent|payment|cost|contract|lease/i,
    bills: /bill|rent|payment|invoice/i,
  };
  if (!(subject[key] ?? vocabulary[section]).test(sentence)
    || /\b(?:fraud|theft|waste|proves?|causes?|causing|profits? fell|too (?:much|high)|your (?:records|expenses|bills) are (?:correct|accurate|complete))\b/i.test(sentence)) return null;
  const detail = { ...evidence, check: sentence };
  return { insight: [detail.finding, detail.scenario, sentence].filter(Boolean).join(" "), detail };
}

// A cache hit still requires an authorized selection and matching database revision.
type Answer = NonNullable<ReturnType<typeof checked>>;
const answers = new Map<string, Answer>();
const pending = new Map<string, Promise<Answer | null>>();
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
  if (cached) return { ...cached, cached: true };
  const existing = pending.get(key);
  if (existing) {
    const insight = await existing;
    await verify();
    return { ...(insight ?? { insight: null }), cached: true };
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
    return { ...(insight ?? { insight: null }), cached: false };
  } finally {
    pending.delete(key);
  }
}
