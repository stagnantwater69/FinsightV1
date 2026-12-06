import { breakdownIntent, isFollowUp, type BreakdownIntent } from "./chatIntents";
import { extractNamedMonths, extractQuestionPeriod, type QuestionPeriod } from "./questionPeriod";

export interface QuestionResolution {
  followUp: boolean;
  /** The question, prefixed with the one before it when it is a follow-up. */
  topicText: string;
  /** Calendar months the question itself names, oldest first. */
  listedMonths: QuestionPeriod[];
  breakdown: BreakdownIntent | null;
  /** Null: the caller's default window. */
  period: QuestionPeriod | null;
}

/**
 * A month-by-month question that names no period means this year; week-by-week,
 * the last 8 weeks. A vendor or category ranking keeps the snapshot's default
 * window, so its list and the snapshot's totals describe the same days.
 */
function defaultBreakdownPeriod(intent: BreakdownIntent, today: Date): QuestionPeriod | null {
  if (intent.groupBy === "month") return extractQuestionPeriod("this year", today);
  if (intent.groupBy === "week") return { selection: { kind: "rolling", days: 56 }, label: "the last 8 weeks" };
  return null;
}

/**
 * The period, months and breakdown a chat question asks about. "What about
 * last year?" names a period but no topic: it borrows the topic (and, when it
 * names none, the period) of the question before it. `allowBreakdown` is false
 * for what-ifs and Spending Impact, which never group by month or week.
 */
export function resolveQuestion(
  question: string,
  today: Date,
  priorQuestions: string[] | undefined,
  allowBreakdown: boolean,
): QuestionResolution {
  const previousQuestion = priorQuestions?.at(-1);
  const followUp = previousQuestion !== undefined && isFollowUp(question);
  const topicText = followUp ? `${previousQuestion} ${question}` : question;
  const listedMonths = extractNamedMonths(question, today);
  const breakdown = allowBreakdown ? breakdownIntent(topicText, listedMonths.length) : null;
  const period =
    extractQuestionPeriod(question, today) ??
    (followUp ? extractQuestionPeriod(previousQuestion, today) : null) ??
    (breakdown ? defaultBreakdownPeriod(breakdown, today) : null);
  return { followUp, topicText, listedMonths, breakdown, period };
}
