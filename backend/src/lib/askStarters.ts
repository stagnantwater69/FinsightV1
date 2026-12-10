import { utcDateKey } from "./dates";
import type { PeriodSelection } from "./reportingPeriod";

/**
 * The fixed wording of every data-picked Ask FinSight starter.
 *
 * One table serves both directions: aiStarters.service builds questions from
 * it, and aiContext recognises a question in exactly this wording and moves
 * the block that answers it to the front of the context (see
 * EVIDENCE_HEADER). Matching the whole question, not a cue word, is what
 * makes that safe: a typed question in the same words gets the same,
 * correct evidence, and anything else is left alone.
 */

export type StarterSignal =
  | "open-findings"
  | "category-rise"
  | "unusual-expenses"
  | "recovery-setup"
  | "recovery-incomplete"
  | "recovery-today-gap"
  | "recovery-behind"
  | "recovery-ahead"
  | "recovery-target-change"
  | "missing-sales-days"
  | "overdue-payment"
  | "upcoming-payment"
  | "records-review"
  | "review-duplicate"
  | "review-amount";

/** Owner-typed names that may appear in a starter; longer ones are left out. */
export const MAX_STARTER_NAME_LENGTH = 30;
const NAME = String.raw`.{1,${MAX_STARTER_NAME_LENGTH}}`;
const PERIOD = String.raw`(?: [^?]+)?`;

const FIXED: Record<Exclude<StarterSignal, "category-rise" | "unusual-expenses" | "overdue-payment" | "upcoming-payment">, string> = {
  "open-findings": "Which flagged expense should I check first?",
  "recovery-setup": "What do I need to set up my sales target?",
  "recovery-incomplete": "Are this month's sales all recorded?",
  "recovery-today-gap": "How much more do I need to sell today?",
  "recovery-behind": "How can I catch up this month?",
  "recovery-ahead": "What does being ahead of target mean?",
  "recovery-target-change": "Why did my daily sales target change?",
  "missing-sales-days": "Which recent days have no sales recorded?",
  "records-review": "Which records need checking first?",
  "review-duplicate": "Is this record entered twice?",
  "review-amount": "Is this amount normal for this category?",
};

const withPeriod = (text: string, period: string) => (period ? `${text} ${period}?` : `${text}?`);

export const STARTER_TEXT = {
  ...FIXED,
  categoryRise: (category: string, period: string) => withPeriod(`Why did my ${category} spending go up`, period),
  unusualExpenses: (period: string) => withPeriod("Which of my expenses look unusual", period),
  overduePayment: (category: string) => `Did I already pay my ${category} bill?`,
  upcomingPayment: (amount: string, category: string) => `What if I pay ${amount} for ${category} now?`,
};

const PATTERNS: [StarterSignal, RegExp][] = [
  ...Object.entries(FIXED).map(([signal, text]): [StarterSignal, RegExp] => [
    signal as StarterSignal,
    new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
  ]),
  ["category-rise", new RegExp(String.raw`^Why did my ${NAME} spending go up${PERIOD}\?$`)],
  ["unusual-expenses", new RegExp(String.raw`^Which of my expenses look unusual${PERIOD}\?$`)],
  ["overdue-payment", new RegExp(String.raw`^Did I already pay my ${NAME} bill\?$`)],
  ["upcoming-payment", new RegExp(String.raw`^What if I pay ₱[\d,]+(?:\.\d{2})? for ${NAME} now\?$`)],
];

/** The starter a question was asked from, or null for anything the owner wrote themselves. */
export function starterSignalOf(question: string): StarterSignal | null {
  const q = question.trim();
  return PATTERNS.find(([, pattern]) => pattern.test(q))?.[0] ?? null;
}

/**
 * The context block that answers each starter, by its === header ===.
 * Null where the answer already sits near the front (the snapshot, the focus
 * block, a Spending Impact scenario).
 */
export const EVIDENCE_HEADER: Record<StarterSignal, string | null> = {
  "open-findings": "=== EXPENSE BEHAVIOR DETAIL ===",
  "unusual-expenses": "=== EXPENSE BEHAVIOR DETAIL ===",
  "category-rise": null,
  "recovery-setup": "=== RECOVERY TARGET DETAIL ===",
  "recovery-incomplete": "=== IS THE DATA COMPLETE? ===",
  "recovery-today-gap": "=== RECOVERY TARGET DETAIL ===",
  "recovery-behind": "=== RECOVERY TARGET DETAIL ===",
  "recovery-ahead": "=== RECOVERY TARGET DETAIL ===",
  "recovery-target-change": "=== RECOVERY TARGET DETAIL ===",
  "missing-sales-days": "=== IS THE DATA COMPLETE? ===",
  "overdue-payment": "=== UPCOMING REPEATING PAYMENTS",
  "upcoming-payment": null,
  "records-review": "=== RECORDS NEEDING REVIEW ===",
  "review-duplicate": null,
  "review-amount": null,
};

/**
 * Moves the block whose header starts with `header` to the front, keeping
 * every other block in order. Blocks are the "", "=== X ===", ... line groups
 * the context builders return.
 */
export function promoteEvidence(blocks: string[][], header: string | null): string[][] {
  if (!header) return blocks;
  const index = blocks.findIndex((block) => block.some((line) => line.startsWith(header)));
  if (index <= 0) return blocks;
  return [blocks[index]!, ...blocks.slice(0, index), ...blocks.slice(index + 1)];
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * The page's period in words the chat's own period parser reads back
 * (lib/questionPeriod), so the answer covers what the owner is looking at.
 * Empty for the default rolling window, which the chat assumes anyway.
 */
export function periodPhrase(selection: PeriodSelection | undefined, today: Date): string {
  if (!selection) return "";
  switch (selection.kind) {
    case "week":
      return "this week";
    case "all":
      return "across all time";
    case "month": {
      if (selection.month === utcDateKey(today).slice(0, 7)) return "this month";
      const [year, month] = selection.month.split("-").map(Number);
      return `in ${MONTH_NAMES[month! - 1]} ${year}`;
    }
    default:
      return "";
  }
}
