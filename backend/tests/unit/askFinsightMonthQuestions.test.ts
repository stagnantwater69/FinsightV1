import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BusinessProfile } from "@prisma/client";

const groupBy = vi.fn();
vi.mock("../../src/config/prisma", () => ({
  prisma: {
    expenseRecord: { groupBy: (...args: unknown[]) => groupBy(...args) },
    expenseCategory: { findMany: async () => [{ id: 1, name: "Raw Materials" }, { id: 2, name: "Rent" }] },
  },
}));

import { extractNamedMonths, extractQuestionPeriod } from "../../src/lib/questionPeriod";
import * as analytics from "../../src/services/aiAnalytics.service";
import { breakdownLines, type Breakdown } from "../../src/services/aiAnalytics.service";
import { groundAnswer, statedFigures, tagFinancialFacts } from "../../src/services/aiAnswer.service";
import type { AskResult } from "../../src/services/ai.service";

// D3 (per-month top categories) is deferred to plan 2.7; these helpers are not exported until then.
const { topMonthCategories, topMonthTieLine } = analytics as unknown as {
  topMonthCategories: (profile: BusinessProfile, today: Date, months: Breakdown) => Promise<Breakdown[]>;
  topMonthTieLine: (months: Breakdown) => string | null;
};

/**
 * Regressions from one owner conversation on 2026-12-05 (records January to
 * November 2026): "May" on its own was dropped as a month, correct month-total
 * sentences were trimmed as unsupported, and "which month … and which
 * category?" was answered with the whole year's top category.
 */

const today = new Date(Date.UTC(2026, 11, 5));
const labels = (question: string) => extractNamedMonths(question, today).map((month) => month.label);

describe("bare \"May\" is the month in month contexts", () => {
  it.each([
    ["What were the expenses in May and June?", ["May 2026", "June 2026"]],
    ["What were the top spending categories in May?", ["May 2026"]],
    ["how much did I spend in may", ["May 2026"]],
    ["expenses for May", ["May 2026"]],
    ["and in May?", ["May 2026"]],
    ["what about May?", ["May 2026"]],
    ["May vs June", ["May 2026", "June 2026"]],
    ["June or May?", ["May 2026", "June 2026"]],
    ["gastos ko noong May?", ["May 2026"]],
    ["magkano gastos ko nitong mayo", ["May 2026"]],
    ["May 2025 expenses", ["May 2025"]],
    // A preposition before it outweighs the pronoun after it.
    ["How much did I spend in May I wonder?", ["May 2026"]],
    ["In May we bought supplies; what were expenses?", ["May 2026"]],
    ["gastos noong May 5", ["May 2026"]],
    ["gastos noong May 5, 2026", ["May 2026"]],
    ["gastos noong may 5?", ["May 2026"]],
    ["gastos noong may 5 hanggang may 20", ["May 2026"]],
  ])("reads %j as naming May", (question, expected) => {
    expect(labels(question)).toEqual(expected);
  });

  it.each([
    ["may I see my expenses this week?", []],
    ["may utang ba ako?", []],
    ["may expenses ba ako last month?", ["November 2026"]],
    ["this may be wrong, what did I spend in June?", ["June 2026"]],
    ["how much may I spend in June?", ["June 2026"]],
    ["you may want to check June", ["June 2026"]],
    ["sa may tindahan, magkano ang nagastos ko?", []],
    ["noong may sakit ako, magkano gastos ko?", []],
    // "may 5 na benta" is "there were 5 sales", not 5 May.
    ["Magkano ang gastos noong may 5 na benta ako?", []],
    // "when there were 5 employees"
    ["Magkano ang gastos noong may 5 empleyado?", []],
    ["May I see my expenses?", []],
    ["you may see June totals", ["June 2026"]],
  ])("does not read the verb or Filipino \"may\" in %j as the month", (question, expected) => {
    expect(labels(question)).toEqual(expected);
  });

  it("grounds \"in May\" in May rather than the default window", () => {
    expect(extractQuestionPeriod("What were the top spending categories in May?", today)).toEqual({
      selection: { kind: "month", month: "2026-05" },
      label: "May 2026",
    });
  });
});

// The owner's year: January 151 records at PHP 86,698.93 … total PHP 935,514.38.
const AMOUNTS = [86698.93, 80000.1, 95000.2, 82000.3, 100863.86, 111851.65, 70000.4, 75000.5, 78000.6, 80000.7, 76097.14];
const NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November"];
const peso = (n: number) => `PHP ${n.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function yearBreakdown(): Breakdown {
  const rows = AMOUNTS.map((amount, i) => ({
    key: `2026-${String(i + 1).padStart(2, "0")}`, label: `${NAMES[i]} 2026`, amount, count: 151 + i, partial: false,
  }));
  return {
    subject: "expense", groupBy: "month", order: "chronological", periodLabel: "January to December 2026, so far",
    rows, empty: [{ key: "2026-12", label: "December 2026", amount: 0, count: 0, partial: false }],
    total: 935514.38, count: rows.reduce((sum, row) => sum + row.count, 0), from: "2026-01-01", to: "2026-12-05",
  };
}

/** The lines buildModuleContext puts before the breakdown, as the real snapshot words them. */
const SNAPSHOT = [
  "=== FINANCIAL SNAPSHOT (January to December 2026, so far) ===",
  "Total recorded expenses this period: PHP 935,514.38",
  "- Raw Materials: PHP 400,000.00 — 42.8% of period expenses, new this period, no prior baseline",
  "Sales recorded this period: PHP 1,200,000.00 across 3,120 sales record(s)",
  "Recovery status (month to date):",
  "- Monthly expenses: PHP 76,097.14 from November 2026 confirmed expense records (161 eligible record(s))",
];
const context = tagFinancialFacts([...SNAPSHOT, ...breakdownLines(yearBreakdown())]).join("\n");
const QUESTION = "base on the records, what is the monthly expense from january 2026 to december 2026";

async function check(answer: string) {
  const ask = vi.fn(async (): Promise<AskResult> => ({ answer, provider: "gemini" }));
  return groundAnswer(ask, { context, question: QUESTION, references: new Map() });
}

describe("a month-by-month answer keeps its correct figures", () => {
  // Deferred to plan 2.7: typed facts carry 'count' as a metric; a token rule can always be phrased around.
  it.skip("keeps every month and the total when the record count is written with a thousands separator", async () => {
    const months = yearBreakdown().rows.map((row) => `- ${row.label}: ${peso(row.amount)} across ${row.count} record(s)`);
    const answer = [
      "Here are your monthly expenses from January 2026 to December 2026:",
      ...months,
      "Your total expenses so far are PHP 935,514.38 across 1,716 record(s).",
    ].join("\n");

    const result = await check(answer);

    expect(result.metadata.amountCheck).toBe("passed");
    expect(result.answer).toBe(answer);
  });

  // Fails closed as at HEAD; plan 2.7 typed fact binding.
  it.skip("keeps a range that names each month after its figure", async () => {
    const answer = "Your expenses ranged from PHP 70,000.40 in July 2026 to PHP 111,851.65 in June 2026.";
    const result = await check(answer);
    expect(result.metadata.amountCheck).toBe("passed");
    expect(result.answer).toBe(answer);
  });

  it.each([
    // A month total that is not in the records.
    "- May 2026: PHP 100,000.00 across 155 record(s)",
    // June's figure given to July.
    "Your expenses ranged from PHP 70,000.40 in June 2026 to PHP 111,851.65 in July 2026.",
    // A record count is not money: "1,716 records" does not vouch for PHP 1,716.
    "Your rent was PHP 1,716.00.",
    // A sum FinSight never gave.
    "May and June together came to PHP 212,715.51.",
    // July's figure, claimed for May with a month phrase pointing at July.
    "May expenses were PHP 70,000.40 in July 2026.",
  ])("still trims an unsupported figure: %j", async (sentence) => {
    const result = await check(`Here is what I found.\n${sentence}`);
    expect(result.metadata.amountCheck).toBe("trimmed");
    expect(result.answer).toBe("Here is what I found.");
  });
});

describe("figures stay with their own month", () => {
  // Two tied top months, each with its own category block.
  const category = (month: string, rows: [string, number][]): Breakdown => ({
    subject: "expense", groupBy: "category", order: "desc", periodLabel: month,
    rows: rows.map(([label, amount]) => ({ key: label, label: `${month}, ${label}`, amount, count: 2, partial: false })),
    empty: [], total: rows.reduce((sum, [, amount]) => sum + amount, 0), count: rows.length * 2, from: null, to: "2026-12-05",
  });
  const tiedContext = tagFinancialFacts([
    ...SNAPSHOT,
    ...breakdownLines(yearBreakdown()),
    ...breakdownLines(category("May 2026", [["Raw Materials", 70863.86], ["Rent", 30000]])),
    ...breakdownLines(category("June 2026", [["Raw Materials", 101851.65], ["Rent", 10000]])),
  ]).join("\n");
  const mayRentTag = tiedContext.match(/2\. May 2026, Rent: PHP 30,000\.00 .*(\[fact:f\d+\])/)![1]!;
  const checkTied = async (answer: string) => {
    const ask = vi.fn(async (): Promise<AskResult> => ({ answer, provider: "gemini" }));
    return (await groundAnswer(ask, { context: tiedContext, question: "which month and which category?", references: new Map() })).metadata.amountCheck;
  };

  it.each([
    "In June 2026, rent was PHP 10,000.00.",
    "In May 2026, rent was PHP 30,000.00.",
    "June 2026 had expenses of PHP 111,851.65.",
  ])("keeps %j", async (answer) => {
    expect(await checkTied(answer)).toBe("passed");
  });

  // Fails closed as at HEAD; plan 2.7 typed fact binding.
  it.skip("keeps the range sentence with tied months", async () => {
    expect(await checkTied("Your expenses ranged from PHP 70,000.40 in July 2026 to PHP 111,851.65 in June 2026.")).toBe("passed");
  });

  it.each([
    // May's rent, given to June: the month is on May's row, so June does not match it.
    "June rent was PHP 30,000.00.",
    "May and June totalled PHP 212,715.51.",
  ])("trims %j", async (answer) => {
    expect(await checkTied(answer)).toBe("trimmed");
  });

  // Pre-existing at HEAD d7b4408; plan 2.7 typed fact binding.
  // The month sits in another clause, or one figure is given to two months.
  it.skip.each([
    "In June 2026, rent was PHP 30,000.00.",
    `In June 2026, rent was PHP 30,000.00 ${"TAG"}.`,
    "May and June each had expenses of PHP 111,851.65.",
    "May and June had expenses of PHP 111,851.65.",
  ])("trims %j", async (answer) => {
    expect(await checkTied(answer.replace("TAG", mayRentTag))).toBe("trimmed");
  });
});

describe("answer-side \"may\" reads as at HEAD", () => {
  const taglishContext = tagFinancialFacts([
    "Sales still needed this month: PHP 72,500.00",
    "Current recorded funds: PHP 5,000.00",
    ...breakdownLines(yearBreakdown()),
  ]).join("\n");
  const checkTaglish = async (answer: string) => {
    const ask = vi.fn(async (): Promise<AskResult> => ({ answer, provider: "gemini" }));
    return (await groundAnswer(ask, { context: taglishContext, question: "magkano pa ang kailangan kong benta?", references: new Map() })).metadata.amountCheck;
  };

  it.each([
    "May kailangan ka pang benta na PHP 72,500.00 ngayong buwan.",
  ])("keeps %j", async (answer) => {
    expect(await checkTaglish(answer)).toBe("passed");
  });

  // Fails closed as at HEAD; needs plan 2.7 typed fact binding to tell existential may from the month.
  it.skip.each([
    "May PHP 5,000.00 ka pang funds.",
  ])("keeps %j (plan 2.7)", async (answer) => {
    expect(await checkTaglish(answer)).toBe("passed");
  });

  it("still reads \"In May\" in an answer as the month", async () => {
    expect(await checkTaglish("In May 2026, expenses were PHP 111,851.65.")).toBe("trimmed");
  });
});

describe("record counts are not money", () => {
  // Deferred to plan 2.7: typed facts carry 'count' as a metric; a token rule can always be phrased around.
  it.skip.each(["1,716 records", "1,716 Records", "1,716 SALES RECORDS", "1,716 counted expense records"])("%j", (text) => {
    expect(statedFigures(`across ${text}`)).toEqual([]);
  });

  it("still reads a separated number without a count noun as money", () => {
    expect(statedFigures("about 1,716 for rent")).toEqual([{ raw: "1,716", value: 1716, kind: "money" }]);
  });

  // Deferred to plan 2.7: typed facts carry 'count' as a metric; a token rule can always be phrased around.
  it.skip.each(["across 1,716 records", "from 1,716 sales records", "1,716 transactions"])("%j is a count", (text) => {
    expect(statedFigures(text)).toEqual([]);
  });

  // A record noun next to a money word is not a count: HEAD read these as money, and still does.
  it.each([
    "You spent 1,716 receipts worth on rent.",
    "about 1,716 records worth of supplies",
    "binayaran mo ang 1,716 receipts",
    "halaga ng 1,716 records",
  ])("%j still holds money, as at HEAD", (text) => {
    expect(statedFigures(text)).toEqual([{ raw: "1,716", value: 1716, kind: "money" }]);
  });

  // Deferred to plan 2.7: typed facts carry 'count' as a metric; a token rule can always be phrased around.
  it.skip("keeps a total whose record count is capitalised", async () => {
    const answer = "Your total expenses so far are PHP 935,514.38 across 1,716 Records.";
    expect((await check(answer)).metadata.amountCheck).toBe("passed");
  });

  // Only record-like nouns are exempt; everything else reads as at HEAD.
  it.each(["You spent 1,716 units of currency on rent.", "across 1,716 items", "across 1,716 days"])("%j still holds money, as at HEAD", (text) => {
    expect(statedFigures(text)).toEqual([{ raw: "1,716", value: 1716, kind: "money" }]);
  });
});

// Deferred until plan 2.7 typed fact binding: per-month category facts need month binding to be safe.
describe.skip("which month … and which category", () => {
  const profile = { id: 7 } as BusinessProfile;
  beforeEach(() => groupBy.mockReset());

  it("reads the categories inside the top-ranked month", async () => {
    groupBy.mockResolvedValue([
      { categoryId: 2, _sum: { amount: 30000 }, _count: { _all: 2 } },
      { categoryId: 1, _sum: { amount: 50000 }, _count: { _all: 40 } },
    ]);
    const ranked: Breakdown = { ...yearBreakdown(), order: "desc", rows: [...yearBreakdown().rows].sort((a, b) => b.amount - a.amount) };

    const [categories] = await topMonthCategories(profile, today, ranked);

    expect(categories?.periodLabel).toBe("June 2026");
    const where = groupBy.mock.calls[0]![0].where;
    expect(where.businessProfileId).toBe(7);
    expect(where.date).toEqual({ gte: new Date(Date.UTC(2026, 5, 1)), lte: new Date(Date.UTC(2026, 5, 30, 23, 59, 59, 999)) });
    expect(breakdownLines(categories!)).toContain("1. June 2026, Raw Materials: PHP 50,000.00 across 40 record(s)");
  });

  it("reads only the days of the top month the ranking covered", async () => {
    groupBy.mockResolvedValue([{ categoryId: 1, _sum: { amount: 50000 }, _count: { _all: 4 } }]);
    // "Last 30 days" from 6 November: November's row covers 6-30 November only.
    const ranked: Breakdown = {
      ...yearBreakdown(), order: "desc", from: "2026-11-06", to: "2026-12-05", periodLabel: "the last 30 days",
      rows: [{ key: "2026-11", label: "November 2026", amount: 60000, count: 9, partial: false }],
    };

    const [categories] = await topMonthCategories(profile, today, ranked);

    expect(groupBy.mock.calls[0]![0].where.date).toEqual({
      gte: new Date(Date.UTC(2026, 10, 6)), lte: new Date(Date.UTC(2026, 10, 30, 23, 59, 59, 999)),
    });
    expect(categories?.periodLabel).toBe("November 2026 (2026-11-06 to 2026-11-30)");
  });

  it("reads every month tied for first", async () => {
    groupBy.mockResolvedValue([{ categoryId: 1, _sum: { amount: 50000 }, _count: { _all: 4 } }]);
    const rows = [
      { key: "2026-03", label: "March 2026", amount: 95000.2, count: 9, partial: false },
      { key: "2026-06", label: "June 2026", amount: 95000.2, count: 8, partial: false },
      { key: "2026-01", label: "January 2026", amount: 86698.93, count: 7, partial: false },
    ];

    const tied = await topMonthCategories(profile, today, { ...yearBreakdown(), order: "desc", rows });

    expect(tied.map((breakdown) => breakdown.periodLabel)).toEqual(["March 2026", "June 2026"]);
  });

  it("says when more months tied than it read", async () => {
    const rows = ["2026-01", "2026-02", "2026-03", "2026-04"].map((key, i) => ({ key, label: `${NAMES[i]} 2026`, amount: 5000, count: 1, partial: false }));
    const months: Breakdown = { ...yearBreakdown(), order: "desc", rows };
    groupBy.mockResolvedValue([]);
    expect(await topMonthCategories(profile, today, months)).toHaveLength(3);
    expect(topMonthTieLine(months)).toBe("- 4 months tied for first; categories are shown for the first 3: January 2026, February 2026, March 2026.");
    expect(topMonthTieLine({ ...months, rows: rows.slice(0, 3) })).toBeNull();
  });

  it("does nothing for a calendar-order list or for sales", async () => {
    expect(await topMonthCategories(profile, today, yearBreakdown())).toEqual([]);
    expect(await topMonthCategories(profile, today, { ...yearBreakdown(), order: "desc", subject: "sales" })).toEqual([]);
    expect(groupBy).not.toHaveBeenCalled();
  });
});

describe("review probes: never looser than HEAD", () => {
  const category = (month: string, rows: [string, number][]): Breakdown => ({
    subject: "expense", groupBy: "category", order: "desc", periodLabel: month,
    rows: rows.map(([label, amount]) => ({ key: label, label: `${month}, ${label}`, amount, count: 2, partial: false })),
    empty: [], total: rows.reduce((sum, [, amount]) => sum + amount, 0), count: rows.length * 2, from: null, to: "2026-12-05",
  });
  const probeContext = tagFinancialFacts([
    ...SNAPSHOT,
    ...breakdownLines(yearBreakdown()),
    ...breakdownLines(category("May 2026", [["Raw Materials", 70863.86], ["Rent", 30000]])),
    ...breakdownLines(category("June 2026", [["Raw Materials", 101851.65], ["Rent", 10000]])),
  ]).join("\n");
  // June's whole-month total equals May's rent.
  const juneThirty: Breakdown = {
    ...yearBreakdown(),
    rows: [{ key: "2026-05", label: "May 2026", amount: 100863.86, count: 155, partial: false }, { key: "2026-06", label: "June 2026", amount: 30000, count: 20, partial: false }],
    total: 130863.86, count: 175,
  };
  const pcContext = tagFinancialFacts([
    ...breakdownLines(juneThirty),
    ...breakdownLines(category("May 2026", [["Raw Materials", 70863.86], ["Rent", 30000]])),
    ...breakdownLines(category("June 2026", [["Raw Materials", 20000], ["Rent", 10000]])),
  ]).join("\n");
  const probe = async (answer: string, ctx = probeContext) => {
    const ask = vi.fn(async (): Promise<AskResult> => ({ answer, provider: "gemini" }));
    return (await groundAnswer(ask, { context: ctx, question: "which month and which category?", references: new Map() })).metadata.amountCheck;
  };

  it.each([
    // HEAD trims all of these; earlier rounds of this change let some through.
    ["P-B1", "May: PHP 111,851.65."],
    ["P-B1 dash", "May — PHP 111,851.65."],
    ["P-B1 hyphen", "May - PHP 111,851.65."],
    ["P-B1 bare", "May PHP 111,851.65."],
    ["P-B2", "May rent was PHP 10,000.00."],
    ["P-B3", "Upa noong May ay PHP 10,000.00."],
    ["P-D", "May expenses were PHP 70,000.40 in July 2026 at may 2 na record."],
    ["P-D first", "may 2 na record, May expenses were PHP 70,000.40 in July 2026."],
    ["P-E", "May 5 expenses were PHP 70,000.40 in July 2026."],
    ["P-E noong", "Noong May 5, expenses were PHP 70,000.40 in July 2026."],
    ["P-F", "May pa expenses were PHP 70,000.40 in July 2026."],
    ["P-F noong", "Noong May PHP 70,000.40 in July 2026."],
  ])("probe %s trims %j", async (_id, answer) => {
    expect(await probe(answer)).toBe("trimmed");
  });

  // Pre-existing at HEAD d7b4408; plan 2.7 typed fact binding.
  it.skip.each([
    ["P-A1", "June recorded expenses were PHP 935,514.38."],
    ["P-A2", "June sales were PHP 1,200,000.00."],
  ])("probe %s trims %j (plan 2.7)", async (_id, answer) => {
    expect(await probe(answer)).toBe("trimmed");
  });

  it("probe P-G trims a month that props up the wrong funds line", async () => {
    const funds = tagFinancialFacts(["Current funds: PHP 5,000.00", "May starting funds: PHP 10,000.00"]).join("\n");
    expect(await probe("Current funds were PHP 10,000.00 in May 2026.", funds)).toBe("trimmed");
  });

  // Pre-existing at HEAD d7b4408; plan 2.7 typed fact binding.
  it.skip("probe P-C trims one figure claimed for two months (plan 2.7)", async () => {
    expect(await probe("May and June each had rent of PHP 30,000.00.", pcContext)).toBe("trimmed");
  });
});
