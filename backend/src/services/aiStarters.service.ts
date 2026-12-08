import { prisma } from "../config/prisma";
import { logger } from "../config/logger";
import { resolveBusinessToday, utcAddDays, utcDateKey } from "../lib/dates";
import { MAX_STARTER_NAME_LENGTH, periodPhrase, STARTER_TEXT, type StarterSignal } from "../lib/askStarters";
import type { PeriodSelection } from "../lib/reportingPeriod";
import { RUNTIME_DETECTION_CONFIG } from "./anomalyDetection/config";
import { getExpenseBehavior, getRecoveryInsight } from "./insights.service";
import { requireOwnedBusinessContext } from "./ownedBusinessContext.service";
import type { InteractionModule } from "./aiContext.service";

/**
 * Ask FinSight's starter questions, picked from what the owner's data shows.
 *
 * DETERMINISTIC, NOT A MODEL CALL: opening the chat must stay free and fast,
 * and a starter is only worth showing if the chat's own context can answer
 * it. So every question here is backed by a fact that buildModuleContext
 * already sends for that module, and most carry no figures: a number in the
 * question is not a recorded fact and the answer checker would not accept it
 * as one. The one exception is the Spending Impact what-if, where the amount
 * IS the scenario the chat simulates. The wording lives in lib/askStarters,
 * which is also how the chat recognises a tapped starter and puts its
 * evidence first.
 */

export interface Starter {
  /** Which rule picked it; "static" for the fixed fallback. Safe to log: no names or amounts. */
  id: StarterSignal | "static";
  text: string;
}

const MAX_STARTERS = 3;
/** Matches aiContext's snapshot: only these categories show a % change to the chat. */
const TOP_CATEGORIES_IN_CONTEXT = 5;
const DEFAULT_EXPENSE_DAYS = 30;
/** Matches the chat's analysed-category cap (MAX_AI_ANALYSIS_CATEGORIES). */
const ANALYSIS_CATEGORIES = 25;
const RECOVERY_COVERAGE_DAYS = 7;
const UPCOMING_PAYMENT_DAYS = 30;
const MIN_RISE_PERCENT = 20;
const MIN_RISE_PESOS = 500;

export const STATIC_STARTERS: Record<InteractionModule, string[]> = {
  Dashboard: ["Summarise this month for me", "What needs my attention?", "How can I reduce my expenses?"],
  "Expense Insights": ["Why did my expenses increase?", "Which category is highest?", "How can I reduce my expenses?"],
  "Spending Impact": ["What if I spend ₱11,000 on a fridge?", "How much of my funds would that use?", "Is this a large expense for me?"],
  "Records Review": ["Why was this flagged?", "What does FinSight compare against?", "How do I stop this being flagged again?"],
  "Recovery Target": ["How much more sales do I need?", "Did I reach today's target?", "What is my adjusted daily target?"],
};

/** Owner-typed names go into a button label: one line, no control characters, short. */
function cleanName(name: string): string | null {
  const clean = name.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
  if (!clean || clean.length > MAX_STARTER_NAME_LENGTH || clean.includes("?")) return null;
  return clean;
}

function pesos(n: number): string {
  return `₱${Math.round(n).toLocaleString("en-PH")}`;
}

/** One failing read must not hide the others; it just contributes nothing. */
async function safely<T>(name: string, load: () => Promise<T[]>): Promise<T[]> {
  try {
    return await load();
  } catch (error) {
    logger.warn({ err: error, signal: name }, "Ask FinSight starter signal failed");
    return [];
  }
}

async function expenseSignals(
  userId: number,
  businessProfileId: number,
  period: PeriodSelection | undefined,
  today: Date,
): Promise<Starter[]> {
  const phrase = periodPhrase(period, today);
  // Separate reads: a failed analysis must not also lose the findings count.
  const [findings, analysis] = await Promise.all([
    safely("findings", async (): Promise<Starter[]> =>
      (await prisma.anomalyFinding.count({ where: { businessProfileId, status: "OPEN" } })) > 0
        ? [{ id: "open-findings", text: STARTER_TEXT["open-findings"] }]
        : []),
    safely("expense-behavior", async (): Promise<Starter[]> => {
      const behavior = await getExpenseBehavior(userId, businessProfileId, period ?? DEFAULT_EXPENSE_DAYS, undefined, {
        maximumAnalysisCategories: ANALYSIS_CATEGORIES,
      });
      const out: Starter[] = [];
      const rise = behavior.categoryTrends
        .slice(0, TOP_CATEGORIES_IN_CONTEXT)
        .filter((t) => t.previous > 0 && t.percentChange !== null && t.percentChange >= MIN_RISE_PERCENT && t.current - t.previous >= MIN_RISE_PESOS)
        .sort((a, b) => b.current - b.previous - (a.current - a.previous))[0];
      const riseName = rise ? cleanName(rise.categoryName) : null;
      if (riseName) out.push({ id: "category-rise", text: STARTER_TEXT.categoryRise(riseName, phrase) });
      if (behavior.unusualExpenses.length > 0) out.push({ id: "unusual-expenses", text: STARTER_TEXT.unusualExpenses(phrase) });
      return out;
    }),
  ]);
  return [...findings, ...analysis];
}

async function recoverySignals(userId: number, businessProfileId: number, today: Date): Promise<Starter[]> {
  // evaluateAlerts: false — showing a starter must never write a notification.
  const r = await getRecoveryInsight(userId, businessProfileId, RECOVERY_COVERAGE_DAYS, undefined, { evaluateAlerts: false });
  const s = (id: Exclude<StarterSignal, "category-rise" | "unusual-expenses" | "overdue-payment" | "upcoming-payment">): Starter => ({
    id,
    text: STARTER_TEXT[id],
  });
  if (r.status === "needs_setup") return [s("recovery-setup")];
  const out: Starter[] = [];
  if (r.status === "no_current_month_data" || r.status === "data_incomplete") out.push(s("recovery-incomplete"));
  // Mirrors completenessLines: an open day before today with nothing recorded. Unrecorded, not "zero sales".
  const todayKey = utcDateKey(today);
  if (r.dailyCoverage.some((d) => d.status !== "closed" && d.sales === 0 && d.date !== todayKey)) out.push(s("missing-sales-days"));
  if (r.todaysTarget > 0 && r.todaysStatus === "below") out.push(s("recovery-today-gap"));
  if (r.status === "behind") out.push(s("recovery-behind"));
  if (r.status === "ahead" || r.status === "covered") out.push(s("recovery-ahead"));
  const change = r.changeSincePreviousDay;
  if (change && change.primaryReason !== "no_material_change" && change.adjustedDailyTargetDelta !== 0) {
    out.push(s("recovery-target-change"));
  }
  return out;
}

async function paymentSignals(businessProfileId: number, today: Date): Promise<Starter[]> {
  if (!RUNTIME_DETECTION_CONFIG.featureFlags.recurring) return [];
  // Same rows, order and window as the chat's upcomingPaymentLines, so what a starter names is in its context.
  const rows = await prisma.recurringSchedule.findMany({
    where: { businessProfileId, isActive: true, nextDueDate: { lte: utcAddDays(today, UPCOMING_PAYMENT_DAYS) } },
    orderBy: [{ nextDueDate: "asc" }, { id: "asc" }],
    take: 5,
    select: { expectedAmount: true, nextDueDate: true, category: { select: { name: true } } },
  });
  const out: Starter[] = [];
  const overdue = rows.find((row) => row.nextDueDate < today);
  const overdueName = overdue ? cleanName(overdue.category.name) : null;
  if (overdueName) out.push({ id: "overdue-payment", text: STARTER_TEXT.overduePayment(overdueName) });
  const next = rows.find((row) => row.nextDueDate >= today && Number(row.expectedAmount) > 0);
  const nextName = next ? cleanName(next.category.name) : null;
  if (next && nextName) out.push({ id: "upcoming-payment", text: STARTER_TEXT.upcomingPayment(pesos(Number(next.expectedAmount)), nextName) });
  return out;
}

async function reviewSignals(businessProfileId: number): Promise<Starter[]> {
  const [expenses, sales] = await Promise.all([
    prisma.expenseRecord.count({ where: { businessProfileId, OR: [{ reviewStatus: "Needs Review" }, { duplicateStatus: "Flagged" }] } }),
    prisma.salesReferenceRecord.count({ where: { businessProfileId, OR: [{ reviewStatus: "Needs Review" }, { duplicateStatus: "Flagged" }] } }),
  ]);
  return expenses + sales > 0 ? [{ id: "records-review", text: STARTER_TEXT["records-review"] }] : [];
}

/** Questions about the one flag the owner opened the chat from; its focus block is already first in context. */
async function findingSignals(businessProfileId: number, findingId: number): Promise<Starter[]> {
  const finding = await prisma.anomalyFinding.findFirst({
    where: { id: findingId, businessProfileId, status: { not: "SHADOW" } },
    select: { type: true, metadata: true },
  });
  if (!finding) return [];
  if (finding.type === "POSSIBLE_DUPLICATE") return [{ id: "review-duplicate", text: STARTER_TEXT["review-duplicate"] }];
  const metadata = (finding.metadata ?? {}) as Record<string, unknown>;
  // Only when the focus block will carry the "Compared against" line.
  return typeof metadata.categoryMean === "number" && typeof metadata.historyCount === "number"
    ? [{ id: "review-amount", text: STARTER_TEXT["review-amount"] }]
    : [];
}

/** Fixed starters whose answer depends on the window, so they name the page's period too. */
const PERIOD_SENSITIVE_STATIC = new Set(["Why did my expenses increase?", "Which category is highest?"]);

function fill(picked: Starter[], module: InteractionModule, phrase: string): Starter[] {
  const seen = new Set<string>();
  const statics = STATIC_STARTERS[module].map((text): Starter => ({
    id: "static",
    text: phrase && PERIOD_SENSITIVE_STATIC.has(text) ? `${text.slice(0, -1)} ${phrase}?` : text,
  }));
  return [...picked, ...statics]
    .filter((starter) => !seen.has(starter.text) && Boolean(seen.add(starter.text)))
    .slice(0, MAX_STARTERS);
}

export async function buildStarterQuestions(
  userId: number,
  businessProfileId: number,
  module: InteractionModule,
  options: { period?: PeriodSelection; findingId?: number } = {},
): Promise<Starter[]> {
  // Outside `safely` on purpose: a business the caller does not own is a 404, not a static list.
  const { profile } = await requireOwnedBusinessContext(userId, businessProfileId);
  const today = resolveBusinessToday(profile.timezone);

  let picked: Starter[];
  switch (module) {
    case "Expense Insights":
      picked = await expenseSignals(userId, businessProfileId, options.period, today);
      break;
    case "Recovery Target":
      picked = await safely("recovery", () => recoverySignals(userId, businessProfileId, today));
      break;
    case "Spending Impact":
      picked = (await safely("payments", () => paymentSignals(businessProfileId, today))).filter((s) => s.id === "upcoming-payment");
      break;
    case "Records Review":
      picked = options.findingId ? await safely("finding", () => findingSignals(businessProfileId, options.findingId!)) : [];
      break;
    case "Dashboard": {
      const [review, recovery, expense, payments] = await Promise.all([
        safely("review", () => reviewSignals(businessProfileId)),
        safely("recovery", () => recoverySignals(userId, businessProfileId, today)),
        expenseSignals(userId, businessProfileId, options.period, today),
        safely("payments", () => paymentSignals(businessProfileId, today)),
      ]);
      // Review already covers flagged records, so expenses contribute their next signal instead.
      const expenseTop = review.length > 0 ? expense.find((s) => s.id !== "open-findings") : expense[0];
      // The top item from each area, in this order, so review work is never the one cut.
      picked = [review[0], recovery[0], expenseTop, payments[0]].filter((s): s is Starter => Boolean(s));
      break;
    }
    default:
      picked = [];
  }

  // The flag the chat was opened from comes first on any screen; its focus block leads the context.
  if (options.findingId && module !== "Records Review") {
    picked = [...(await safely("finding", () => findingSignals(businessProfileId, options.findingId!))), ...picked];
  }
  const starters = fill(picked, module, periodPhrase(options.period, today));
  // Shown-rate measurement: signal ids only, never names or amounts.
  logger.info({ event: "ask_starters_shown", module, signals: starters.map((s) => s.id) }, "Ask FinSight starters shown");
  return starters;
}
