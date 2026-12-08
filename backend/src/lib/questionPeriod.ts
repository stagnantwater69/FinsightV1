import { utcAddDays, utcDateKey, utcIsoWeekday } from "./dates";
import type { PeriodSelection } from "./reportingPeriod";

/**
 * The period a chat question names, read deterministically from its words.
 *
 * Ask FinSight used to ground every answer in the last 30 days, so "what did I
 * spend in January?" was answered from September's figures, or not at all. The
 * period is parsed HERE rather than left to the model because it decides which
 * rows the server reads: a model that misread "Enero" would quietly answer
 * about the wrong month with figures that looked authoritative.
 *
 * English, Filipino and Taglish phrasings are all recognised. Anything not
 * recognised returns null and the caller keeps its default window, which is
 * the behaviour before this existed.
 */
export interface QuestionPeriod {
  selection: PeriodSelection;
  /** How the period is described back to the owner and the model, e.g. "January 2022". */
  label: string;
}

const MONTH_NAMES: Record<string, number> = {
  january: 1, jan: 1, enero: 1,
  february: 2, feb: 2, pebrero: 2, febrero: 2,
  march: 3, mar: 3, marso: 3,
  april: 4, apr: 4, abril: 4,
  may: 5, mayo: 5,
  june: 6, jun: 6, hunyo: 6,
  july: 7, jul: 7, hulyo: 7,
  august: 8, aug: 8, agosto: 8,
  september: 9, sept: 9, sep: 9, setyembre: 9, septiyembre: 9,
  october: 10, oct: 10, oktubre: 10,
  november: 11, nov: 11, nobyembre: 11,
  december: 12, dec: 12, disyembre: 12,
};

const MONTH_LABELS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** Longest rolling window a question may ask for — beyond this, "all time" is the honest reading. */
const MAX_ROLLING_DAYS = 366;

function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

function monthSelection(year: number, month: number): QuestionPeriod {
  return { selection: { kind: "month", month: monthKey(year, month) }, label: `${MONTH_LABELS[month - 1]} ${year}` };
}

/** A whole calendar year, as a rolling window ending on 31 December (or today, for the current year). */
function yearSelection(year: number, today: Date): QuestionPeriod | null {
  const start = new Date(Date.UTC(year, 0, 1));
  if (start > today) return null;
  const yearEnd = new Date(Date.UTC(year, 11, 31));
  const end = yearEnd < today ? yearEnd : today;
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  return { selection: { kind: "rolling", days, endDate: end }, label: year === today.getUTCFullYear() ? `${year} so far` : `${year}` };
}

const OTHER_MONTHS = Object.keys(MONTH_NAMES).filter((name) => name !== "may").join("|");
const MONTH_JOIN = String.raw`(?:,|&|and|or|to|vs\.?|versus|through|thru|till|until|-|–|at|hanggang(?:\s+sa)?|kumpara(?:\s+sa)?|compared\s+(?:to|with))`;
const MAY_AS_WORD = /^\s+(?:i|we|you|he|she|they|it|be|have|has|not|also|still|need|want|help|ask|know|see|get|ba|na|ako|akong|kami|tayo|sila|ka|kang|utang|pera|sakit)\b/;
/**
 * "Since May sales are low, show …": a reason, not a start date. Only with a
 * separate request after a comma or semicolon; "since January sales are up?" stays a start.
 */
const CAUSAL_AFTER = /^\s+(?!(?:i|we|you|he|she|they|it|my|our)\b)[a-z]+\s+(?:are|is|were|was)\b[^,;?]*[,;]\s*[a-z]/;
const isCausalSince = (before: string, after: string) => /\bsince\s*$/.test(before) && CAUSAL_AFTER.test(after);

/** Lowercase, plain apostrophes, single spaces: "PHP  2025" reads like "PHP 2025". */
const normalize = (question: string) => question.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ");

/**
 * "may" is also an English verb ("may I…") and Filipino for "there is" ("may
 * utang", "sa may tindahan"), so without a year it counts as the month only
 * where a month is expected: beside another month ("May and June"), after a
 * time preposition ("in May", "noong May 5"), or as the question's last word.
 */
function bareMayIsMonth(before: string, after: string): boolean {
  // "in May I wonder", "In May we bought…": the preposition settles it before the pronoun can.
  if (/\b(?:in|during|for|until|till|through|thru|from)\s*$/.test(before)) return true;
  // Taglish "since may utang pa ako" is "since I still owe": after "since", "may" is the month only
  // when nothing but punctuation, the end, or a date follows ("since May?", "since May 5").
  if (/\bsince\s*$/.test(before)) {
    return /^\s*(?:[?.!,;:)]|$)/.test(after) || /^\s*(?:[1-9]|[12]\d|3[01])(?:\s*(?:[,.?!]|$)|\s+(?:19|20)\d{2}\b)/.test(after);
  }
  if (MAY_AS_WORD.test(after)) return false;
  // "Noong June, may binayaran ba ako?": after a bare comma, "may" is the month only if the list
  // goes on ("June, May and July", "June, May 2025", "June, May?").
  const commaOnly = new RegExp(String.raw`\b(?:${OTHER_MONTHS})\b\.?\s*,\s*$`).test(before);
  const listGoesOn = new RegExp(String.raw`^\s*(?:[?.!,;:)]|$|(?:19|20)\d{2}\b|(?:${OTHER_MONTHS}|and|at|&|or)\b)`).test(after);
  return (new RegExp(String.raw`\b(?:${OTHER_MONTHS})\b\.?\s*${MONTH_JOIN}\s*$`).test(before) && (!commaOnly || listGoesOn))
    || new RegExp(String.raw`^\s*${MONTH_JOIN}\s*(?:${OTHER_MONTHS})\b`).test(after)
    || /^\s*(?:[?.!,;:)]|$)/.test(after)
    || /\b(?:on|of|by|before|after|last|early|late|mid)\s*$/.test(before)
    || LAST_YEAR_AFTER.test(after)
    // "May 5 to 10, 2026", "May 5-10?": a day range that ends the question or meets a year.
    || /^\s*(?:[1-9]|[12]\d|3[01])\s*(?:to|-|–)\s*(?:[1-9]|[12]\d|3[01])\s*(?:[,.?!;]|$|(?:19|20)\d{2}\b)/.test(after)
    // Filipino "noong may …" is just as often "back when there was …" ("may 5 empleyado", "may 5 na benta"):
    // it is the month only as a date, a day 1-31 followed by the end, punctuation, a year or a range word.
    || (/\b(?:noong|nung|nitong|ngayong|sa|ng|hanggang)\s*$/.test(before)
      && /^\s*(?:[1-9]|[12]\d|3[01])(?:\s*(?:[,.?!]|$)|\s+(?:(?:19|20)\d{2}|hanggang|to|at)\b)/.test(after));
}

const LAST_YEAR_AFTER = /^\s*,?\s*(?:of\s+|ng\s+)?(?:last year|(?:noong\s+)?nakaraang taon|noong isang taon)\b/;
const THIS_MONTH = /\b(this month|ngayong buwan|(?:ngayong )?buwang ito)\b/;

/**
 * Every month the question names, in the order it names them. A month name
 * may carry a year on either side: "January 2022", "jan 2022", "2022 January".
 * A bare "may" counts only where a month is expected (see bareMayIsMonth).
 */
function namedMonths(q: string, today: Date): QuestionPeriod[] {
  const thisYear = today.getUTCFullYear();
  const thisMonth = today.getUTCMonth() + 1;
  const found: QuestionPeriod[] = [];
  // "January, March and June 2025": one year written once covers every month listed.
  const years = new Set(q.match(/\b(?:19|20)\d{2}\b/g) ?? []);
  const soleYear = years.size === 1 ? [...years][0] : undefined;
  const monthPattern = new RegExp(`\\b(${Object.keys(MONTH_NAMES).join("|")})\\b(?:\\s*,?\\s*((?:19|20)\\d{2}))?`, "g");
  for (const match of q.matchAll(monthPattern)) {
    const name = match[1]!;
    const month = MONTH_NAMES[name]!;
    const before = q.slice(Math.max(0, match.index! - 6), match.index!).match(/((?:19|20)\d{2})\s*$/);
    const yearText = match[2] ?? before?.[1];
    if (!yearText && isCausalSince(q.slice(0, match.index!), q.slice(match.index! + name.length))) continue;
    if (name === "may") {
      if (!yearText && !bareMayIsMonth(q.slice(0, match.index!), q.slice(match.index! + name.length))) continue;
    } else if (name.length === 3 && !yearText && !["jan", "feb", "apr", "aug", "sep", "oct", "nov", "dec"].includes(name)) {
      // Three-letter English words that are also month abbreviations ("mar", "jun")
      // only count beside a year.
      continue;
    }
    // No year: "last year" right after it, the question's one year, else the most recent such month that has started.
    const lastYear = !yearText && LAST_YEAR_AFTER.test(q.slice(match.index! + match[0].length));
    const year = yearText ?? soleYear;
    found.push(monthSelection(lastYear ? thisYear - 1 : year ? Number(year) : month > thisMonth ? thisYear - 1 : thisYear, month));
  }
  return found;
}

const monthKeyOf = (period: QuestionPeriod) => (period.selection.kind === "month" ? period.selection.month : "");

/**
 * Every distinct calendar month the question names, oldest first, including
 * "this month" and "last month".
 */
export function extractNamedMonths(question: string, today: Date): QuestionPeriod[] {
  const q = normalize(question);
  const thisYear = today.getUTCFullYear();
  const thisMonth = today.getUTCMonth() + 1;
  const months = namedMonths(q, today);
  if (THIS_MONTH.test(q)) months.push(monthSelection(thisYear, thisMonth));
  if (/\b(last month|nakaraang buwan|noong isang buwan|previous month)\b/.test(q)) {
    months.push(thisMonth === 1 ? monthSelection(thisYear - 1, 12) : monthSelection(thisYear, thisMonth - 1));
  }
  const distinct = months.filter((month, index) => months.findIndex((other) => other.label === month.label) === index);
  return distinct.sort((a, b) => monthKeyOf(a).localeCompare(monthKeyOf(b)));
}

/**
 * Two calendar months to set side by side — "October vs September",
 * "this month compared with last month" — oldest first. Null unless the
 * question names exactly two different months: three or more are answered
 * by the month-by-month breakdown instead, which used to drop all but two.
 */
export function extractComparedMonths(question: string, today: Date): [QuestionPeriod, QuestionPeriod] | null {
  const q = normalize(question);
  // "from January 2026 to December 2026" names a span; its endpoints are not a comparison unless the owner asks for one.
  if ((RANGE_PATTERN.test(q) || BETWEEN_PATTERN.test(q)) && !COMPARE_CUE.test(q)) return null;
  const months = extractNamedMonths(question, today);
  return months.length === 2 ? (months as [QuestionPeriod, QuestionPeriod]) : null;
}

const MONTH_WORD = `(${Object.keys(MONTH_NAMES).join("|")})`;
const YEAR_WORD = "((?:19|20)\\d{2})";
const RANGE_PATTERN = new RegExp(
  `\\b${MONTH_WORD}\\.?(?:\\s*,?\\s*${YEAR_WORD})?\\s*(?:to|through|thru|until|till|-|–|hanggang(?: sa)?)\\s*${MONTH_WORD}\\b\\.?(?:\\s*,?\\s*${YEAR_WORD})?`,
);
/** "between March and May", "sa pagitan ng Marso at Mayo": the same groups as RANGE_PATTERN. */
const BETWEEN_PATTERN = new RegExp(
  `\\b(?:between|sa pagitan ng)\\s+${MONTH_WORD}\\.?(?:\\s*,?\\s*${YEAR_WORD})?\\s+(?:and|at|&)\\s+${MONTH_WORD}\\b\\.?(?:\\s*,?\\s*${YEAR_WORD})?`,
);
const SINCE_PATTERN = new RegExp(`\\b(?:since|simula(?: noong)?|mula noong)\\s+${MONTH_WORD}\\b\\.?(?:\\s*,?\\s*${YEAR_WORD})?`);
/** Two months written as a pair: "May and June", "June & July 2025", "May 5 to June 10", "October vs September". */
const MONTH_PAIR_PATTERN = new RegExp(
  String.raw`\b${MONTH_WORD}\.?(?:\s+\d{1,2}(?:st|nd|rd|th)?)?(?:\s*,?\s*${YEAR_WORD})?\s*(?:and|at|&|,|or|to|-|–|hanggang(?: sa)?|vs\.?|versus|kumpara(?: sa)?|compared (?:to|with))\s*${MONTH_WORD}\b`,
);
const EXCLUSION_CUE = /\b(?:not|hindi|except|excluding|without|only|lang|maliban)\b/;
const COMPARE_CUE =/\b(?:compar\w*|vs\.?|versus|against|kumpara\w*|ikumpara|difference|diff|pagkakaiba|pinagkaiba)\b/;
const QUARTER_PATTERN = new RegExp(
  `\\b(?:${YEAR_WORD}\\s+)?(?:q([1-4])|(first|second|third|fourth|1st|2nd|3rd|4th|unang|ikalawang|ikatlong|ika-?apat na) quarter)\\b(?:\\s*(?:(?:of|ng)\\s+)?${YEAR_WORD})?`,
);
const QUARTER_WORDS: Record<string, number> = {
  first: 1, "1st": 1, second: 2, "2nd": 2, third: 3, "3rd": 3, fourth: 4, "4th": 4,
  unang: 1, ikalawang: 2, ikatlong: 3, "ikaapat na": 4, "ika-apat na": 4,
};

/** Whole months from (y1, m1) to (y2, m2), ending today when the span is still in progress. */
function monthSpan(y1: number, m1: number, y2: number, m2: number, today: Date, label?: string): QuestionPeriod | null {
  const start = new Date(Date.UTC(y1, m1 - 1, 1));
  const lastDay = new Date(Date.UTC(y2, m2, 0));
  if (start > today || lastDay < start) return null;
  const end = lastDay < today ? lastDay : today;
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  const span =
    y1 === y2 ? `${MONTH_LABELS[m1 - 1]} to ${MONTH_LABELS[m2 - 1]} ${y2}` : `${MONTH_LABELS[m1 - 1]} ${y1} to ${MONTH_LABELS[m2 - 1]} ${y2}`;
  const text = label ? `${label} (${span})` : span;
  return { selection: { kind: "rolling", days, endDate: end }, label: end < lastDay ? `${text}, so far` : text };
}

/** "January to March", "Oct 2025 - Feb 2026", "Q1 2026", "second quarter". */
function monthRange(q: string, today: Date): QuestionPeriod | null {
  const thisYear = today.getUTCFullYear();
  // "the difference between March and May" sets two months side by side; it is not March to May.
  const range = q.match(RANGE_PATTERN) ?? (COMPARE_CUE.test(q) ? null : q.match(BETWEEN_PATTERN));
  if (range) {
    const m1 = MONTH_NAMES[range[1]!]!;
    const m2 = MONTH_NAMES[range[3]!]!;
    let y2 = range[4] ? Number(range[4]) : range[2] ? Number(range[2]) + (m2 < m1 ? 1 : 0) : thisYear;
    let y1 = range[2] ? Number(range[2]) : m1 <= m2 ? y2 : y2 - 1;
    // No year given and the span has not started yet: the owner means the last one.
    if (!range[2] && !range[4] && new Date(Date.UTC(y1, m1 - 1, 1)) > today) {
      y1 -= 1;
      y2 -= 1;
    }
    return monthSpan(y1, m1, y2, m2, today);
  }
  // "since January": from that month to today.
  const since = q.match(SINCE_PATTERN);
  const outsideSince = since ? q.replace(since[0], " ") : q;
  const sinceIsDate =
    since !== null
    // The target must be a month by the same rules as everywhere else ("since Jun resigned",
    // "since may utang", "since May sales are low, …" are not); namedMonths applies them.
    && namedMonths(q, today).length > 0
    // Another month or a year elsewhere is the period asked for; "since" was not.
    && namedMonths(outsideSince, today).length === 0
    && !/\b(?:19|20)\d{2}\b/.test(outsideSince);
  if (since && sinceIsDate) {
    const m1 = MONTH_NAMES[since[1]!]!;
    const y1 = since[2] ? Number(since[2]) : m1 > today.getUTCMonth() + 1 ? thisYear - 1 : thisYear;
    return monthSpan(y1, m1, thisYear, 12, today);
  }
  const quarter = q.match(QUARTER_PATTERN);
  if (quarter) {
    const n = quarter[2] ? Number(quarter[2]) : QUARTER_WORDS[quarter[3]!]!;
    const yearText = quarter[1] ?? quarter[4];
    let year = yearText ? Number(yearText) : thisYear;
    if (!yearText && new Date(Date.UTC(year, (n - 1) * 3, 1)) > today) year -= 1;
    return monthSpan(year, (n - 1) * 3 + 1, year, n * 3, today, `Q${n} ${year}`);
  }
  return null;
}

function daySelection(year: number, month: number, day: number): QuestionPeriod | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1) return null;
  return { selection: { kind: "rolling", days: 1, endDate: date }, label: `${MONTH_LABELS[month - 1]} ${day}, ${year}` };
}

/*
 * "<Month> <n>" is a day only on positive evidence; otherwise it stays the month, as before.
 * Any list of count words ("June 5 items", "June 12 new customers") can be bypassed by a modifier.
 */
const DAY = String.raw`(?:ika-?)?([1-9]|[12]\d|3[01])(st|nd|rd|th)?\b`;
const MONTH_DAY_PATTERN = new RegExp(String.raw`\b${MONTH_WORD}\.?\s+${DAY}`, "g");
/** "May 5 to 10": days of one month. */
const MONTH_DAY_RANGE_PATTERN = new RegExp(
  String.raw`\b${MONTH_WORD}\.?\s+${DAY}\s*(?:to|-|–|until|till|through|thru|hanggang(?: sa)?)\s*${DAY}`, "g",
);
const YEAR_NEXT = /^\s*,?\s*(?:19|20)\d{2}\b/;
const ENDS_HERE = /^\s*(?:[?!;]|\.(?!\d)|$)/;
const DATE_PREPOSITION = /\b(?:on|noong|nung|sa|ng)\s*$/;

/** "2026-05-05", "noong May 5", "June 3rd 2025": one calendar day; "May 5 to 10": days of one month. */
function dayPeriod(q: string, today: Date): QuestionPeriod | null {
  const iso = [...q.matchAll(/\b((?:19|20)\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g)];
  if (iso.length > 1) return null;
  if (iso.length === 1) return daySelection(Number(iso[0]![1]), Number(iso[0]![2]), Number(iso[0]![3]));
  // The day belongs to the one month the question names, so "from May 5 to June 10" stays a span.
  const months = namedMonths(q, today);
  if (months.length !== 1) return null;
  const [year, month] = monthKeyOf(months[0]!).split("-").map(Number) as [number, number];
  const isMonth = (match: RegExpMatchArray) =>
    MONTH_NAMES[match[1]!] === month && (match[1] !== "may" || bareMayIsMonth(q.slice(0, match.index!), q.slice(match.index! + 3)));
  const before = (match: RegExpMatchArray) => q.slice(0, match.index!);
  const after = (match: RegExpMatchArray) => q.slice(match.index! + match[0].length);
  for (const match of q.matchAll(MONTH_DAY_RANGE_PATTERN)) {
    const [first, last] = [Number(match[2]), Number(match[4])];
    if (!isMonth(match) || last <= first || !daySelection(year, month, last)) continue;
    // "noong June 5 to 10 customers a day …": a count. "from May 5 to 10", "May 5 to 10, 2026": days.
    if (!ENDS_HERE.test(after(match)) && !/^\s*,/.test(after(match)) && !YEAR_NEXT.test(after(match))) continue;
    return {
      selection: { kind: "rolling", days: last - first + 1, endDate: new Date(Date.UTC(year, month - 1, last)) },
      label: `${MONTH_LABELS[month - 1]} ${first} to ${last}, ${year}`,
    };
  }
  for (const match of q.matchAll(MONTH_DAY_PATTERN)) {
    if (!isMonth(match)) continue;
    const rest = after(match);
    const prepositioned = DATE_PREPOSITION.test(before(match));
    const comma = /^\s*,(?!\d)/.test(rest);
    // An ordinal alone is not enough: "my June 2nd highest expense" ranks within June.
    const ordinal = match[3] !== undefined || /^\S+\s+ika/.test(match[0]);
    const dated =
      YEAR_NEXT.test(rest) || ENDS_HERE.test(rest)
      // "noong May 5, magkano?": a comma ends the date only after a date preposition.
      || (prepositioned && comma)
      || (ordinal && (prepositioned || comma));
    if (dated) return daySelection(year, month, Number(match[2]));
  }
  return null;
}

/**
 * A year without "in"/"noong"/"about" counts on positive evidence only: it starts the question or follows a
 * time word, AND the question ends there or a sales/expense noun follows ("2025 expenses", "2025?").
 * "over 2025 expenses", "PHP 2025 expenses", "2025 sales records" are counts and amounts.
 */
const YEAR_FIGURE_AFTER = String.raw`(?=\s*(?:[?!;,]|\.(?!\d)|$)|\s+(?:expenses?|spending|sales|revenue|income|costs?|gastos|benta|kita|profits?|totals?|summary|report)\b(?!\s+(?:transactions?|records?|receipts?|items?|entries|entry)\b))`;
const BARE_YEAR = new RegExp(String.raw`(?:^\s*|\b(?:ng|ngayong|nitong|year|taong)\s+)((?:19|20)\d{2})\b${YEAR_FIGURE_AFTER}`);

export function extractQuestionPeriod(question: string, today: Date): QuestionPeriod | null {
  const q = normalize(question);
  const thisYear = today.getUTCFullYear();
  const thisMonth = today.getUTCMonth() + 1;

  if (/\b(all[- ]time|ever|since (i|we) started|from the (start|beginning)|lahat ng panahon|kahit kailan)\b/.test(q)) {
    return { selection: { kind: "all" }, label: "all time" };
  }

  if (/\b(this week|ngayong linggo|this wk)\b/.test(q)) {
    return { selection: { kind: "week" }, label: "this week" };
  }
  if (/\b(last week|nakaraang linggo|noong isang linggo)\b/.test(q)) {
    const thisMonday = utcAddDays(today, -(utcIsoWeekday(today) - 1));
    const lastSunday = utcAddDays(thisMonday, -1);
    return {
      selection: { kind: "rolling", days: 7, endDate: lastSunday },
      label: `last week (${utcDateKey(utcAddDays(lastSunday, -6))} to ${utcDateKey(lastSunday)})`,
    };
  }

  if (THIS_MONTH.test(q) || /\bthis mo\b/.test(q)) {
    return monthSelection(thisYear, thisMonth);
  }
  if (/\b(last month|nakaraang buwan|noong isang buwan|previous month)\b/.test(q)) {
    return thisMonth === 1 ? monthSelection(thisYear - 1, 12) : monthSelection(thisYear, thisMonth - 1);
  }

  const lastNDays = q.match(/\b(?:last|past|nakaraang)\s+(\d{1,3})\s+(days?|araw)\b/);
  if (lastNDays) {
    const days = Number(lastNDays[1]);
    if (days >= 1 && days <= MAX_ROLLING_DAYS) {
      return { selection: { kind: "rolling", days }, label: `the last ${days} day${days === 1 ? "" : "s"}` };
    }
  }

  const range = monthRange(q, today);
  if (range) return range;

  const day = dayPeriod(q, today);
  if (day) return day;

  // "2022-01" — an explicit month key.
  const isoMonth = q.match(/\b((?:19|20)\d{2})-(0[1-9]|1[0-2])\b/);
  if (isoMonth) return monthSelection(Number(isoMonth[1]), Number(isoMonth[2]));

  // Three or more months ("January, February and March") cover the span between them. Two in a
  // row do only when written as a pair ("May and June") with nothing excluded: "July 2025 only,
  // not June 2025" keeps July. Two apart ("January and March") keep the first: a span would add
  // the month between them to every total.
  const listed = extractNamedMonths(q, today);
  const monthIndex = (period: QuestionPeriod) => {
    const [year, month] = monthKeyOf(period).split("-").map(Number) as [number, number];
    return year * 12 + month;
  };
  const pairedSpan =
    listed.length === 2 && monthIndex(listed[1]!) - monthIndex(listed[0]!) === 1
    && MONTH_PAIR_PATTERN.test(q) && !EXCLUSION_CUE.test(q);
  if (listed.length >= 3 || pairedSpan) {
    const [y1, m1] = monthKeyOf(listed[0]!).split("-").map(Number) as [number, number];
    const [y2, m2] = monthKeyOf(listed[listed.length - 1]!).split("-").map(Number) as [number, number];
    const span = monthSpan(y1, m1, y2, m2, today);
    if (span) return span;
  }

  const named = namedMonths(q, today)[0];
  if (named) return named;

  if (/\b(this year|ngayong taon|year[- ]to[- ]date|ytd)\b/.test(q)) return yearSelection(thisYear, today);
  if (/\b(last year|nakaraang taon|noong isang taon)\b/.test(q)) return yearSelection(thisYear - 1, today);
  // "about" so a follow-up "what about 2024?" names its year.
  const bareYear = q.match(/\b(?:in|for|of|about|noong|nung|sa|during)\s+((?:19|20)\d{2})\b/) ?? q.match(BARE_YEAR);
  if (bareYear) return yearSelection(Number(bareYear[1]), today);

  // Last, so "Yesterday I asked about last year's expenses" means last year.
  // A leading reason ("since may sale ako kahapon, …") is not the period asked about.
  const asked = q.replace(/^\s*(?:since|because|dahil|kasi)\b[^,;]*[,;]/, " ");
  const daysBack = /\b(?:the )?day before yesterday\b|\bkamakalawa\b/.test(asked) ? 2 : /\b(?:yesterday|kahapon)\b/.test(asked) ? 1 : 0;
  if (daysBack) {
    const day = utcAddDays(today, -daysBack);
    const name = daysBack === 1 ? "yesterday" : "the day before yesterday";
    return { selection: { kind: "rolling", days: 1, endDate: day }, label: `${name} (${utcDateKey(day)})` };
  }
  return null;
}

/**
 * The period a page's selector holds, as the chat describes it. Structured in,
 * structured out: no wording round-trip. Used when a typed question names no
 * period of its own (see buildModuleContext's `pagePeriod`).
 */
export function questionPeriodFromSelection(selection: PeriodSelection): QuestionPeriod {
  switch (selection.kind) {
    case "week":
      return { selection, label: "this week" };
    case "all":
      return { selection, label: "all time" };
    case "month": {
      const [year, month] = selection.month.split("-").map(Number);
      return monthSelection(year!, month!);
    }
    default:
      return { selection, label: `the last ${selection.days} day${selection.days === 1 ? "" : "s"}` };
  }
}
