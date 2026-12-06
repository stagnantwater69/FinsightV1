import { describe, expect, it } from "vitest";
import {
  breakdownIntent, HYPOTHETICAL_CUE, isFollowUp, PURCHASE_WORD, recoveryWhatIf, reductionWhatIf,
} from "../../src/lib/chatIntents";
import { resolveBusinessToday, utcDateKey } from "../../src/lib/dates";
import { extractComparedMonths } from "../../src/lib/questionPeriod";
import { resolveQuestion } from "../../src/lib/questionResolution";
import { resolveReportingWindow } from "../../src/lib/reportingPeriod";
import { extractScenario } from "../../src/lib/scenario";

/**
 * Plan item 1.1: how Ask FinSight resolves an owner's question into a period,
 * the months it names and the breakdown it asks for. No AI calls.
 *
 * Every expected value is what the owner meant, not what the parser returns
 * today. A case the parser gets wrong is `gap`, run with `it.fails` so the
 * suite stays green and the gap stays visible; the reason names the plan item
 * that fixes it. When a fix lands, its `gap` cases start failing: delete the
 * `gap` field and they become regression cases. CORPUS_SHOW_GAPS=1 runs the
 * gap cases as ordinary tests, to see what the parser returns for each.
 *
 * `resolve` below calls resolveQuestion, the resolver buildModuleContext
 * uses, for modules other than Spending Impact. Only the what-if check that
 * switches breakdowns off and `onlyMonths` (aiContext buildModuleContext)
 * are repeated here.
 */

function resolve(question: string, today: Date, priorQuestions?: string | string[]) {
  const prior = typeof priorQuestions === "string" ? [priorQuestions] : priorQuestions;
  const extracted = extractScenario(question);
  const whatIf =
    recoveryWhatIf(question) !== null || reductionWhatIf(question) !== null
    || (extracted.amount !== null && HYPOTHETICAL_CUE.test(question) && PURCHASE_WORD.test(question));
  const { period, listedMonths: months, breakdown } = resolveQuestion(question, today, prior, !whatIf);
  const onlyMonths = months.length >= 3
    ? months.map((month) => (month.selection.kind === "month" ? month.selection.month : "")).filter(Boolean)
    : undefined;
  return { period, months, onlyMonths, breakdown, compared: extractComparedMonths(question, today) };
}

interface Case {
  q: string;
  /** Resolved period label, or null for "no period: the caller's default window". Undefined = not asserted. */
  period?: string | null;
  /** Rolling window length in days, when the period is a span. */
  days?: number;
  /** First and last calendar day the period covers (resolveReportingWindow), "YYYY-MM-DD". */
  range?: [string, string];
  /** The months a month-by-month answer keeps inside its span ("YYYY-MM"). */
  onlyMonths?: string[];
  /** Calendar months named, oldest first (extractNamedMonths). */
  months?: string[];
  /** The two months set side by side, or null. */
  compared?: [string, string] | null;
  /** "subject:groupBy", or null for no breakdown. */
  breakdown?: string | null;
  followUp?: boolean;
  /** The earlier questions, oldest first; one string for a single earlier turn. */
  prior?: string | string[];
  /** Why the parser is wrong today, and the plan item that fixes it. */
  gap?: string;
}

const MONTH_LABEL = /^(January|February|March|April|May|June|July|August|September|October|November|December) (\d{4})$/;
const MONTH_NUMBER: Record<string, string> = {
  January: "01", February: "02", March: "03", April: "04", May: "05", June: "06",
  July: "07", August: "08", September: "09", October: "10", November: "11", December: "12",
};

function check(c: Case, today: Date) {
  const r = resolve(c.q, today, c.prior);
  if (c.period !== undefined) expect(r.period?.label ?? null).toBe(c.period);
  // A single-month label must select exactly that month.
  const single = c.period ? MONTH_LABEL.exec(c.period) : null;
  if (single) expect(r.period?.selection).toEqual({ kind: "month", month: `${single[2]}-${MONTH_NUMBER[single[1]!]}` });
  if (c.days !== undefined) expect(r.period?.selection).toMatchObject({ kind: "rolling", days: c.days });
  if (c.range !== undefined) {
    const window = r.period ? resolveReportingWindow(r.period.selection, today) : null;
    expect(window?.start && window.end ? [utcDateKey(window.start), utcDateKey(window.end)] : null).toEqual(c.range);
  }
  if (c.onlyMonths !== undefined) expect(r.onlyMonths).toEqual(c.onlyMonths);
  if (c.months !== undefined) expect(r.months.map((m) => m.label)).toEqual(c.months);
  if (c.compared !== undefined) expect(r.compared?.map((m) => m.label) ?? null).toEqual(c.compared);
  if (c.breakdown !== undefined) expect(r.breakdown ? `${r.breakdown.subject}:${r.breakdown.groupBy}` : null).toBe(c.breakdown);
  if (c.followUp !== undefined) expect(isFollowUp(c.q)).toBe(c.followUp);
}

function cases(title: string, today: Date, table: Case[]) {
  describe(title, () => {
    for (const c of table) {
      const name = `${c.prior ? `[after ${JSON.stringify(c.prior)}] ` : ""}${JSON.stringify(c.q)}${c.gap ? ` (gap: ${c.gap})` : ""}`;
      (c.gap && !process.env.CORPUS_SHOW_GAPS ? it.fails : it)(name, () => check(c, today));
    }
  });
}

/** Business-local today, Asia/Manila. */
const DEC_5 = new Date(Date.UTC(2026, 11, 5));

describe("frozen business-local dates", () => {
  it("resolves Manila midnight, not UTC midnight", () => {
    expect(resolveBusinessToday("Asia/Manila", new Date("2025-12-31T16:00:00Z"))).toEqual(new Date(Date.UTC(2026, 0, 1)));
    expect(resolveBusinessToday("Asia/Manila", new Date("2025-12-31T15:59:59.999Z"))).toEqual(new Date(Date.UTC(2025, 11, 31)));
    expect(resolveBusinessToday("Asia/Manila", new Date("2026-12-30T16:00:00Z"))).toEqual(new Date(Date.UTC(2026, 11, 31)));
    // 1 December in Manila while UTC is still on 30 November.
    expect(resolveBusinessToday("Asia/Manila", new Date("2026-11-30T16:00:00Z"))).toEqual(new Date(Date.UTC(2026, 11, 1)));
  });
});

describe("the owner's real conversation (mandatory)", () => {
  cases("Q1 to Q5, today 2026-12-05", DEC_5, [
    { q: "base on the records, what is the monthly expense from january 2026 to december 2026", period: "January to December 2026, so far", days: 339, breakdown: "expense:month" },
    { q: "What were the expenses in May and June?", months: ["May 2026", "June 2026"], compared: ["May 2026", "June 2026"], breakdown: null, followUp: false },
    { q: "but you just listed the total expense in may 2026 in the ranking", period: "May 2026", months: ["May 2026"], breakdown: null },
    { q: "What were the top spending categories in May?", period: "May 2026", months: ["May 2026"], breakdown: "expense:category" },
    { q: "what month have the highest expense in 2026? and in which category?", period: "2026 so far", days: 339, months: [], breakdown: "expense:month" },
    // Q1 names a range, not two months to compare: its endpoints must not start a January-vs-December comparison.
    { q: "base on the records, what is the monthly expense from january 2026 to december 2026", compared: null },
    // Q2 asks about both months; the answer basis and snapshot cover May only.
    { q: "What were the expenses in May and June?", period: "May to June 2026" },
  ]);

  it("Q5 ranks months, highest first", () => {
    expect(breakdownIntent("what month have the highest expense in 2026? and in which category?")?.order).toBe("desc");
  });

  // 1.4: "which category" is asked of the winning month, not the whole year. The `then` shape is a
  // proposal; backend-api may name it differently when 1.4 lands, as long as it ties category to the top month.
  it.fails("Q5 also asks for the category breakdown of the winning month (gap: 1.4 dependent category)", () => {
    expect(breakdownIntent("what month have the highest expense in 2026? and in which category?")).toMatchObject({
      subject: "expense", groupBy: "month", order: "desc", then: { groupBy: "category", within: "top-month" },
    });
  });
});

describe("\"may\": verb, existential or the month", () => {
  cases("English", DEC_5, [
    { q: "May I see my expenses?", period: null, months: [] },
    { q: "May I ask how much I spent in June?", period: "June 2026", months: ["June 2026"] },
    { q: "How much did I spend in May?", period: "May 2026", months: ["May 2026"] },
    { q: "May and June expenses", months: ["May 2026", "June 2026"], compared: ["May 2026", "June 2026"] },
    { q: "May?", period: "May 2026", months: ["May 2026"] },
    { q: "expenses in May 2025", period: "May 2025", months: ["May 2025"] },
    { q: "What were May expenses?", period: "May 2026", months: ["May 2026"], gap: "1.1 parser: needs a disambiguation that doesn't break Taglish existential may" },
    { q: "How much did I spend in May last year?", period: "May 2025", months: ["May 2025"] },
    { q: "What were May sales?", period: "May 2026", months: ["May 2026"], gap: "1.1 parser: needs a disambiguation that doesn't break Taglish existential may" },
    { q: "June compared with last year", period: "June 2026", months: ["June 2026"] },
    { q: "May I compare this with last year?", period: "2025", months: [] },
  ]);
  cases("Filipino and Taglish", DEC_5, [
    { q: "may utang ba ako?", period: null, months: [] },
    { q: "may 5 na benta ako kahapon", months: [] },
    // Taglish "may" + an English noun is "there are", not the month.
    { q: "May sales noong 2025?", period: "2025", months: [] },
    { q: "May sales ba ako ngayong buwan?", period: "December 2026" },
    { q: "May sales ba ako kahapon?", months: [], range: ["2026-12-04", "2026-12-04"] },
    { q: "may expenses pa ako na hindi na-record", period: null, months: [] },
    { q: "May sales po ba?", period: null, months: [] },
    { q: "gastos noong May ng nakaraang taon", period: "May 2025", months: ["May 2025"] },
    { q: "may 5 na benta ako kahapon", range: ["2026-12-04", "2026-12-04"] },
    { q: "noong may 5 empleyado pa kami, magkano ang gastos?", period: null, months: [] },
    { q: "may tanong ako tungkol sa gastos", period: null, months: [] },
    { q: "May bayad pa ba ako sa supplier?", period: null, months: [] },
    { q: "magkano ang gastos sa may tindahan?", period: null, months: [] },
    { q: "gastos ko noong May", period: "May 2026", months: ["May 2026"] },
    { q: "may benta ba ako sa May?", period: "May 2026", months: ["May 2026"] },
    { q: "gastos noong May 5", months: ["May 2026"] },
    { q: "gastos noong May 5", range: ["2026-05-05", "2026-05-05"] },
    { q: "expenses on June 3rd 2025", range: ["2025-06-03", "2025-06-03"] },
    // Two dates are a span, not the first day; an amount after a month is not a day.
    { q: "sales from May 5 to June 10", period: "May to June 2026", months: ["May 2026", "June 2026"] },
    { q: "paid June 5,000 for rent", period: "June 2026" },
    { q: "noong may 5 empleyado pa kami", period: null, months: [] },
    { q: "magkano ang gastos ko noong Mayo?", period: "May 2026", months: ["May 2026"] },
    { q: "benta noong Mayo at Hunyo", months: ["May 2026", "June 2026"], compared: ["May 2026", "June 2026"] },
    // After "June," a "may" that starts a clause is "there is"; in a list it is the month.
    { q: "Noong June, may binayaran ba akong rent?", period: "June 2026", months: ["June 2026"], compared: null },
    { q: "Noong June, may utang ba ako?", period: "June 2026", months: ["June 2026"] },
    { q: "June, May and July expenses", months: ["May 2026", "June 2026", "July 2026"] },
    { q: "June, May 2025", months: ["May 2025", "June 2025"] },
    { q: "Magkano ang gastos sa May kumpara sa June?", months: ["May 2026", "June 2026"], compared: ["May 2026", "June 2026"] },
  ]);
});

describe("lists of months", () => {
  cases("pairs, adjacent and not", DEC_5, [
    { q: "October vs September", months: ["September 2026", "October 2026"], compared: ["September 2026", "October 2026"], breakdown: null },
    { q: "compare January and March expenses", months: ["January 2026", "March 2026"], compared: ["January 2026", "March 2026"], breakdown: null },
    { q: "November 2025 and March 2026", months: ["November 2025", "March 2026"], compared: ["November 2025", "March 2026"] },
    { q: "May 2025 vs May 2026", months: ["May 2025", "May 2026"], compared: ["May 2025", "May 2026"] },
    { q: "Hunyo kumpara sa Hulyo", months: ["June 2026", "July 2026"], compared: ["June 2026", "July 2026"] },
    // Two months in a row cover both; two apart keep the first, so the month between adds nothing.
    { q: "October vs September", period: "September to October 2026", days: 61 },
    { q: "compare January and March expenses", period: "January 2026" },
    // Excluding one of two adjacent months is not a span.
    { q: "Show July 2025 expenses only, not June 2025.", period: "July 2025" },
    { q: "July 2025 lang, hindi June", period: "July 2025" },
    { q: "June & July 2025", period: "June to July 2025" },
    // A range the owner asks to compare is still a comparison.
    { q: "compare January to March", period: "January to March 2026", compared: ["January 2026", "March 2026"] },
    { q: "expenses from January to March", compared: null },
    { q: "this month compared with last month", months: ["November 2026", "December 2026"], compared: ["November 2026", "December 2026"] },
    { q: "ngayong buwan kumpara sa nakaraang buwan", months: ["November 2026", "December 2026"], compared: ["November 2026", "December 2026"] },
  ]);
  cases("three or more: month by month over their span", DEC_5, [
    { q: "January, March and June expenses", period: "January to June 2026", days: 181, months: ["January 2026", "March 2026", "June 2026"], onlyMonths: ["2026-01", "2026-03", "2026-06"], compared: null, breakdown: "expense:month" },
    { q: "January, March and June 2025", period: "January to June 2025", days: 181, months: ["January 2025", "March 2025", "June 2025"], onlyMonths: ["2025-01", "2025-03", "2025-06"], breakdown: "expense:month" },
    { q: "Jan, Feb, Mar 2025 sales", period: "January to March 2025", days: 90, months: ["January 2025", "February 2025", "March 2025"], breakdown: "sales:month" },
    { q: "December 2025, January and February 2026", period: "December 2025 to February 2026", days: 90, months: ["December 2025", "January 2026", "February 2026"] },
    { q: "gastos noong Hunyo, Hulyo at Agosto", period: "June to August 2026", days: 92, months: ["June 2026", "July 2026", "August 2026"], breakdown: "expense:month" },
    { q: "March, January and February 2026", period: "January to March 2026", days: 90, months: ["January 2026", "February 2026", "March 2026"] },
  ]);
});

describe("ranges, quarters and year to date", () => {
  cases("ranges", DEC_5, [
    { q: "expenses from January to March", period: "January to March 2026", days: 90 },
    { q: "Jan 2025 - Mar 2026", period: "January 2025 to March 2026", days: 455 },
    { q: "gastos mula Enero hanggang Marso", period: "January to March 2026", days: 90 },
    { q: "benta mula Oktubre hanggang sa Disyembre 2025", period: "October to December 2025", days: 92 },
    { q: "September to December", period: "September to December 2026, so far", days: 96 },
    { q: "between March and May", period: "March to May 2026", days: 92, compared: null },
    { q: "benta sa pagitan ng Marso at Mayo 2025", period: "March to May 2025", days: 92 },
    { q: "how much have I spent since January?", period: "January to December 2026, so far", days: 339 },
    { q: "since March 2025", range: ["2025-03-01", "2026-12-05"] },
    { q: "how much since I started?", period: "all time" },
  ]);
  cases("quarters", DEC_5, [
    { q: "Q1 2026", period: "Q1 2026 (January to March 2026)", days: 90 },
    { q: "first quarter of 2025", period: "Q1 2025 (January to March 2025)", days: 90 },
    { q: "2nd quarter 2025 expenses", period: "Q2 2025 (April to June 2025)", days: 91 },
    { q: "Q3", period: "Q3 2026 (July to September 2026)", days: 92 },
    { q: "Q4", period: "Q4 2026 (October to December 2026), so far", days: 66 },
    { q: "gastos sa unang quarter", period: "Q1 2026 (January to March 2026)", days: 90 },
    { q: "benta sa ikalawang quarter", period: "Q2 2026 (April to June 2026)", days: 91 },
    { q: "ikatlong quarter ng 2025", period: "Q3 2025 (July to September 2025)", days: 92 },
    { q: "gastos sa ikaapat na quarter", period: "Q4 2026 (October to December 2026), so far", days: 66 },
  ]);
  cases("this year, last year, so far", DEC_5, [
    { q: "so far this year", period: "2026 so far", days: 339 },
    { q: "magkano na ang gastos ko ngayong taon?", period: "2026 so far", days: 339 },
    { q: "total expenses last year", period: "2025", days: 365 },
    { q: "benta noong 2024", period: "2024", days: 366 },
    { q: "gastos noong nakaraang taon", period: "2025", range: ["2025-01-01", "2025-12-31"] },
    { q: "2025 expenses", range: ["2025-01-01", "2025-12-31"] },
    { q: "year to date expenses", period: "2026 so far", days: 339 },
    { q: "YTD sales", period: "2026 so far", days: 339 },
    { q: "2025 sales", period: "2025", days: 365 },
    { q: "2025?", period: "2025" },
    // Amounts are not years.
    { q: "I paid 2025 pesos for rice", period: null },
    { q: "PHP 2025 expenses on supplies", period: null },
    { q: "₱2025 sales today", period: null },
    { q: "1,2025 expenses", period: null },
  ]);

  // Product judgement pending owner confirmation: the last three completed months (September to November),
  // not 90 rolling days. Either beats the silent default window.
  it.fails("\"expenses for the last 3 months\" covers September to November 2026 (gap: 1.1 gap: backend-api parser has no month-count window; 1.7)", () => {
    check({ q: "expenses for the last 3 months", range: ["2026-09-01", "2026-11-30"] }, DEC_5);
  });
});

describe("explicit and single months", () => {
  cases("today 2026-12-05", DEC_5, [
    { q: "expenses for 2026-05", period: "May 2026", months: [] },
    { q: "2025-12 sales", period: "December 2025" },
    { q: "what did I spend in august", period: "August 2026" },
    { q: "spending in Enero 2022", period: "January 2022" },
    { q: "ngayong Disyembre", period: "December 2026" },
    { q: "this month", period: "December 2026" },
    { q: "kumusta ngayong buwan", period: "December 2026" },
    { q: "last month", period: "November 2026" },
    { q: "gastos noong nakaraang buwan", period: "November 2026" },
    { q: "benta noong isang buwan", period: "November 2026" },
    { q: "gastos sa buwang ito", period: "December 2026" },
    { q: "buwang ito kumpara sa nakaraang buwan", compared: ["November 2026", "December 2026"] },
    { q: "gastos noong Pebrero", period: "February 2026" },
    { q: "gastos noong Febrero", period: "February 2026" },
    { q: "benta noong Setyembre", period: "September 2026" },
    { q: "benta noong Septiyembre", period: "September 2026" },
  ]);
  // Weeks are ISO, Monday to Sunday. 5 Dec 2026 is a Saturday; "this week" spans the whole week and
  // windowDateFilter stops counting at today.
  cases("weeks and days, today Saturday 2026-12-05", DEC_5, [
    { q: "this week", period: "this week", range: ["2026-11-30", "2026-12-06"] },
    { q: "gastos ngayong linggo", period: "this week", range: ["2026-11-30", "2026-12-06"] },
    { q: "last week", period: "last week (2026-11-23 to 2026-11-29)", range: ["2026-11-23", "2026-11-29"] },
    { q: "benta noong nakaraang linggo", range: ["2026-11-23", "2026-11-29"] },
    { q: "magkano ang gastos ko kahapon?", range: ["2026-12-04", "2026-12-04"] },
    { q: "how much did I spend yesterday?", range: ["2026-12-04", "2026-12-04"] },
    { q: "expenses on 2026-05-05", range: ["2026-05-05", "2026-05-05"] },
    // Two dates are not the first one alone.
    { q: "2026-05-05 to 2026-05-07", period: "May 2026" },
  ]);
  cases("future periods", DEC_5, [
    { q: "expenses in January 2027", period: "January 2027" },
    { q: "December 2026 to February 2027", period: "December 2026 to February 2027, so far", days: 5 },
    // Neither may quietly become another period: "February 2027" alone, or the default window.
    { q: "February to April 2027", range: ["2027-02-01", "2027-04-30"], gap: "1.7: an unstarted span falls back to its first month; flagging it as future is also 1.7" },
    { q: "expenses in 2027", range: ["2027-01-01", "2027-12-31"], gap: "1.7: a future year falls back to the default window; flagging it as future is also 1.7" },
  ]);
});

describe("one rule must not swallow another", () => {
  cases("today 2026-12-05", DEC_5, [
    // "yesterday" is the period only when nothing else is named.
    { q: "Yesterday I asked about expenses last year", period: "2025" },
    { q: "Kahapon tinanong ko ang gastos ngayong buwan", period: "December 2026" },
    { q: "yesterday's expenses", range: ["2026-12-04", "2026-12-04"] },
    { q: "the day before yesterday", range: ["2026-12-03", "2026-12-03"] },
    { q: "gastos ko kamakalawa", range: ["2026-12-03", "2026-12-03"] },
    // Days of one month; a number that counts things is not a day.
    { q: "Sales from May 5 to 10", range: ["2026-05-05", "2026-05-10"], days: 6 },
    { q: "In June 5 items were sold; show expenses", period: "June 2026" },
    { q: "benta noong June 5 piraso lang", period: "June 2026" },
    { q: "In June 5 sales were recorded; what were my total expenses?", period: "June 2026" },
    // A day needs positive evidence (ordinal, year, end of question, day range, date preposition + comma);
    // a number followed by any other word keeps the month, however the count is worded.
    { q: "In June 5 large expenses were recorded. What were my total expenses?", period: "June 2026" },
    { q: "In June 12 new customers placed orders. What were my total sales?", period: "June 2026" },
    { q: "In June 5 to 10 new customers came", period: "June 2026" },
    // A day range needs evidence after its second number too; a preposition before it is not enough.
    { q: "Noong June 5 to 10 customers a day ang bumibili; magkano ang sales ko?", period: "June 2026" },
    { q: "May 5 to 10, 2026", range: ["2026-05-05", "2026-05-10"] },
    { q: "June 5 expenses", period: "June 2026" },
    // "noong may 5 <word>" stays "back when there were 5 …", like "noong may 5 empleyado".
    { q: "noong May 5 na benta", period: null, months: [] },
    { q: "noong may 5?", range: ["2026-05-05", "2026-05-05"] },
    { q: "noong May 5, magkano?", range: ["2026-05-05", "2026-05-05"] },
    { q: "June 5, 2025", range: ["2025-06-05", "2025-06-05"] },
    { q: "gastos noong June ika-5", range: ["2026-06-05", "2026-06-05"] },
    { q: "June 5?", range: ["2026-06-05", "2026-06-05"] },
    // An ordinal alone is not a date: it ranks within the month.
    { q: "What was my June 2nd highest expense?", period: "June 2026" },
    { q: "expenses on June 3rd", range: ["2026-06-03", "2026-06-03"] },
    // "since" as a reason, not a start: only with a separate request after a comma or semicolon.
    { q: "Since May sales are low, show this year's expenses.", period: "2026 so far", months: [] },
    { q: "Since June expenses were high, what were my sales this year?", period: "2026 so far", months: [] },
    { q: "since May?", period: "May to December 2026, so far" },
    { q: "since January, sales are up?", period: "January to December 2026, so far" },
    { q: "Since January sales are up?", period: "January to December 2026, so far" },
    // Taglish "since may …" is "since there is …"; another named period wins over "since".
    { q: "Since may utang pa ako, show my July 2025 expenses.", period: "July 2025", months: ["July 2025"] },
    { q: "since may sale ako kahapon, magkano ang gastos?", period: null, months: [] },
    // A three-letter name without a year is a person, not a month (HEAD's reading: the default window).
    { q: "Since Jun resigned, show my payroll expenses.", period: null, months: [] },
    { q: "Since Mar left, how much did I spend?", period: null, months: [] },
    { q: "since Jun 2025", range: ["2025-06-01", "2026-12-05"] },
    // "difference between" compares two months.
    { q: "What is the difference between March and May expenses?", months: ["March 2026", "May 2026"], compared: ["March 2026", "May 2026"] },
    { q: "pagkakaiba ng gastos sa pagitan ng Marso at Mayo", compared: ["March 2026", "May 2026"] },
    // Filipino pronoun forms after "may <noun>".
    { q: "May expenses akong hindi naitala.", period: null, months: [] },
    { q: "may sales kaming hindi pa nailista", period: null, months: [] },
    // Counts and spaced amounts are not years.
    { q: "I recorded 2025 sales transactions", period: null },
    { q: "PHP  2025 expenses", period: null },
    { q: "₱ 2025 expenses", period: null },
    { q: "2025 sales records", period: null },
    { q: "Have I logged over 2025 expenses?", period: null },
    // HEAD behaviour; ambiguous count vs year, plan 2.7.
    { q: "about 2025 sales records", period: "2025" },
    { q: "nearly 2025 receipts", period: null },
    { q: "what about 2024?", period: "2024" },
    { q: "expenses in 2025", period: "2025" },
    { q: "gastos noong 2025", period: "2025" },
  ]);
});

describe("no period: the default window, per grouping", () => {
  cases("today 2026-12-05", DEC_5, [
    { q: "how much did I spend on rice?", period: null, months: [], breakdown: null },
    { q: "Why was this flagged?", period: null, breakdown: null },
    { q: "show my monthly expenses", period: "2026 so far", days: 339, breakdown: "expense:month" },
    { q: "which month had the highest sales?", period: "2026 so far", breakdown: "sales:month" },
    { q: "anong buwan ang pinakamalaki ang benta?", period: "2026 so far", breakdown: "sales:month" },
    { q: "weekly spending", period: "the last 8 weeks", breakdown: "expense:week" },
    { q: "which vendor did I pay the most?", period: null, breakdown: "expense:vendor" },
    { q: "top expense categories", period: null, breakdown: "expense:category" },
    { q: "pinakamataas na gastos kada buwan noong 2025", period: "2025", breakdown: "expense:month" },
  ]);
  cases("what-ifs are not breakdowns", DEC_5, [
    { q: "what if my monthly costs were 100k?", period: null, breakdown: null },
    { q: "what if I cut Supplies by 10% per month?", period: null, breakdown: null },
    { q: "what if I buy a 12,000 fridge this month, which month would hurt least?", breakdown: null },
  ]);
});

describe("follow-ups", () => {
  cases("detected, borrowing topic and period", DEC_5, [
    { prior: "What were the top spending categories in May?", q: "what about June?", followUp: true, period: "June 2026", breakdown: "expense:category" },
    { prior: "What were the top spending categories in June?", q: "and in May?", followUp: true, period: "May 2026", breakdown: "expense:category" },
    { prior: "which month had the highest expense?", q: "how about last year?", followUp: true, period: "2025", breakdown: "expense:month" },
    { prior: "monthly expenses in 2025", q: "same for sales", followUp: true, period: "2025" },
    { prior: ["What were the top spending categories in May?", "what about June?"], q: "and in July?", followUp: true, period: "July 2026" },
    { prior: "top expense categories in March 2026", q: "e yung June naman?", followUp: true, period: "June 2026", breakdown: "expense:category" },
    { prior: "gastos ko kada buwan noong 2025", q: "kumusta naman ang Hulyo?", followUp: true },
    { prior: "magkano ang benta noong Marso 2026?", q: "June naman?", followUp: true, period: "June 2026" },
    { prior: "monthly sales in 2025", q: "and for this year?", followUp: true, period: "2026 so far", breakdown: "sales:month" },
    { prior: "How much did I spend in 2024?", q: "What about 2025 naman?", followUp: true, period: "2025" },
    { prior: "How much did I spend in 2024?", q: "What about 2025 by month?", followUp: true, period: "2025", breakdown: "expense:month" },
    { prior: "How much did I spend in 2024?", q: "What about 2025's expenses?", followUp: true, period: "2025" },
  ]);
  cases("not follow-ups", DEC_5, [
    { q: "What were the expenses in May and June?", followUp: false },
    { q: "May I ask about June?", followUp: false },
    { q: "how much did I spend on rice?", followUp: false },
    { q: "what about the total I spent on supplies for every single month of this year, including the ones I forgot?", followUp: false },
  ]);
  cases("known gaps", DEC_5, [
    { prior: "What were the expenses in June 2025?", q: "and in May?", followUp: true, period: "May 2025", gap: "2.3 follow-up year inheritance" },
    { prior: "expenses in May 2025", q: "e yung June naman?", followUp: true, period: "June 2025", gap: "2.3 follow-up year inheritance" },
    { prior: "monthly expenses in 2025", q: "what about sales?", followUp: true, period: "2025", breakdown: "sales:month", gap: "2.3 a follow-up's new subject should replace the borrowed one" },
    { prior: "gastos ko kada buwan ngayong taon", q: "paano naman ang benta?", followUp: true, period: "2026 so far", breakdown: "sales:month", gap: "2.3 a follow-up's new subject should replace the borrowed one" },
    { prior: "monthly expenses in 2025", q: "same for sales", breakdown: "sales:month", gap: "2.3 a follow-up's new subject should replace the borrowed one" },
    { prior: "gastos ko kada buwan noong 2025", q: "kumusta naman ang Hulyo?", period: "July 2025", gap: "2.3 follow-up year inheritance" },
    // Three turns: the topic and year come from the first question, two turns back.
    { prior: ["What were the top spending categories in May?", "what about June?"], q: "and in July?", breakdown: "expense:category", gap: "2.3 a chain borrows only the immediately previous question" },
    { prior: ["monthly sales in 2025", "what about March?"], q: "and in April?", period: "April 2025", gap: "2.3 follow-up year inheritance across a chain" },
  ]);
});

describe("midnight and year boundaries", () => {
  const JAN_1 = resolveBusinessToday("Asia/Manila", new Date("2025-12-31T16:00:00Z"));
  const DEC_31 = resolveBusinessToday("Asia/Manila", new Date("2026-12-30T16:00:00Z"));
  const DEC_1 = resolveBusinessToday("Asia/Manila", new Date("2026-11-30T16:00:00Z"));
  const JAN_15 = new Date(Date.UTC(2027, 0, 15));

  cases("1 January 2026, 00:00 Manila", JAN_1, [
    { q: "this month", period: "January 2026" },
    { q: "last month", period: "December 2025" },
    { q: "nakaraang buwan", period: "December 2025" },
    { q: "December", period: "December 2025" },
    { q: "this year", period: "2026 so far", days: 1 },
    { q: "last year", period: "2025", days: 365 },
    { q: "Q4", period: "Q4 2025 (October to December 2025)", days: 92 },
    { q: "Q1", period: "Q1 2026 (January to March 2026), so far", days: 1 },
    { q: "November to January", period: "November 2025 to January 2026, so far", days: 62 },
    { q: "monthly expenses", period: "2026 so far", breakdown: "expense:month" },
  ]);
  cases("31 December 2026, 00:00 Manila", DEC_31, [
    { q: "this month", period: "December 2026" },
    { q: "December", period: "December 2026" },
    { q: "this year", period: "2026 so far", days: 365 },
    { q: "Q4", days: 92 },
    { q: "January", period: "January 2026" },
  ]);
  cases("1 December 2026 in Manila, still 30 November in UTC", DEC_1, [
    { q: "this month", period: "December 2026" },
    { q: "last month", period: "November 2026" },
    { q: "December", period: "December 2026" },
  ]);
  cases("15 January 2027: December means last year", JAN_15, [
    { q: "December", period: "December 2026" },
    { q: "expenses in December", period: "December 2026", months: ["December 2026"] },
    { q: "last month", period: "December 2026" },
    { q: "December vs January", compared: ["December 2026", "January 2027"] },
    { q: "monthly expenses last year", period: "2026", days: 365, breakdown: "expense:month" },
    { q: "this year", period: "2027 so far", days: 15 },
    { q: "Q4", period: "Q4 2026 (October to December 2026)", days: 92 },
    { q: "May?", period: "May 2026" },
  ]);
});
