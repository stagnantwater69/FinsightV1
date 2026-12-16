import type { AskInput, AskResult } from "./ai.service";
import type { AnswerTable } from "./aiAnalytics.service";

/**
 * Everything that happens to a model's answer between the provider and the
 * owner's screen.
 *
 * The system prompt asks the model to stay grounded, cite records by tag and
 * end with follow-up questions. This file is where those requests are CHECKED
 * rather than trusted — the same stance the purchase review takes with
 * `stripsVerdict` and the category classifier takes by matching names back
 * against the owner's own list:
 *
 *   1. Financial figures must agree with their cited source and named subject.
 *      Question-only figures require conditional or owner-attributed wording.
 *      After one revision, unsupported claims are removed.
 *   2. Record tags resolve only to records that were in THIS message's
 *      context. The context is built from the owner's own business profile,
 *      so a tag can never open another owner's record — and a tag the model
 *      invented, or copied from an earlier turn, is simply dropped.
 *   3. Page tags resolve only against a fixed catalogue.
 *   4. Follow-up suggestions are parsed off the last line, bounded, and held
 *      to the same amount rule as the answer.
 */

// ============================================================
// Shapes returned to the clients
// ============================================================

/** A record the answer mentioned, as the server read it — never the model's wording. */
export interface RecordReference {
  kind: "record";
  recordType: "expense" | "sales";
  id: number;
  label: string;
  amount: number;
  /** YYYY-MM-DD */
  date: string;
}

/**
 * Pages Fin may point to. The clients own the route each key opens — web and
 * mobile name their screens differently — so only the key crosses the wire.
 */
export const PAGE_CATALOGUE = {
  dashboard: "Dashboard",
  records: "Records",
  "review-queue": "Needs review",
  "expense-insights": "Expense Insights",
  budget: "Budget Target",
  "spending-impact": "Spending Impact",
  categories: "Categories",
  "add-expense": "Add an expense",
  "add-sales": "Add sales",
  "scan-receipt": "Scan a receipt",
} as const;
export type PageKey = keyof typeof PAGE_CATALOGUE;

export interface PageLink {
  key: PageKey;
  label: string;
}

/**
 * Something the owner can do from the chat with one tap.
 *
 * Built by the SERVER from facts it already holds (the flag the owner opened,
 * the amount it parsed), never chosen by the model. The client still runs the
 * existing endpoint only when the owner presses the button, so nothing happens
 * on the owner's behalf.
 */
export type ChatAction =
  | {
      kind: "review-finding";
      findingId: number;
      label: string;
      status: "CONFIRMED" | "DISMISSED" | "RESOLVED";
      feedback: "CONFIRMED_UNUSUAL" | "EXPECTED_TRANSACTION" | "DUPLICATE" | "INCORRECT_MATCH" | "NO_LONGER_RELEVANT";
    }
  | { kind: "open-spending-impact"; amount: number; label: string }
  /** Opens the Add expense / Add sales form filled in. The owner still saves it. */
  | { kind: "prefill-record"; recordType: "expense" | "sales"; amount: number; description: string; label: string }
  /** Turns a repeating expense FinSight detected into a watched schedule, through the existing confirm endpoint. */
  | { kind: "watch-recurring-pattern"; patternId: number; label: string }
  /** Opens Records filtered to what the answer was about. Every filter came from the server's own read. */
  | {
      kind: "open-records";
      recordType: "expense" | "sales";
      dateFrom: string;
      dateTo: string;
      categoryId?: number;
      keyword?: string;
      label: string;
    };

/** A grouped list the clients draw under the answer (see aiAnalytics.service). */
export type { AnswerTable };

/** What the answer's figures were drawn from, for the "Figures from…" line. */
export interface AnswerBasis {
  expenseRecords: number;
  salesRecords: number;
  /** YYYY-MM-DD, or null for all time. */
  from: string | null;
  to: string;
}

/** How the amount check went, so the clients can be honest about a trimmed answer. */
export type AmountCheck = "passed" | "revised" | "trimmed";

export interface AnswerMetadata {
  references: RecordReference[];
  pages: PageLink[];
  actions: ChatAction[];
  followUps: string[];
  /** The period the answer was grounded in, e.g. "January 2022". */
  period: string | null;
  amountCheck: AmountCheck;
  /** A ranked list FinSight computed, drawn by the clients under the answer. */
  table?: AnswerTable;
  basis?: AnswerBasis;
  /** What the question was read as, e.g. ["breakdown:month", "tool:find_records"]. For rating analysis only. */
  intents?: string[];
  /**
   * "How Fin got this": the steps FinSight itself ran for this answer, in plain
   * words. Built from what the server did (period source, lookups, what-ifs,
   * the amount check), never from the model's text.
   */
  trace?: string[];
}

// ============================================================
// Amount grounding
// ============================================================

/**
 * Peso amounts and percentages the answer states. Bare small integers ("9
 * records", "3 flags") and dates are deliberately NOT treated as amounts:
 * counts are not money, and policing every digit would reject answers that
 * are fine.
 */
export interface StatedFigure {
  raw: string;
  value: number;
  kind: "money" | "percent";
}

export type KnownFigure = Pick<StatedFigure, "value" | "kind">;

const ACCOUNTING_MONEY_PATTERN = /\([ \t]*(?:[-−][ \t]*)?(?:PHP|₱)[ \t]*(?:[-−][ \t]*)?(\d[\d,]*(?:\.\d+)?)([ \t]?[kK]\b)?[ \t]*\)/gi;
const MONEY_PATTERN = /(?:(?<![\d.,])([-−])[ \t]*)?(?:PHP|₱)[ \t]*([-−])?[ \t]*(\d[\d,]*(?:\.\d+)?)([ \t]?[kK]\b)?/gi;
const WORD_MONEY_PATTERN = /(?<![\w.,])([-−]?[ \t]*\d[\d,]*(?:\.\d+)?)([ \t]?[kK]\b)?[ \t]*(?:pesos?|pisos?|php)\b/gi;
const PREFIX_WORD_MONEY_PATTERN = /\b(?:pesos?|pisos?)\s+([-−]?[ \t]*\d[\d,]*(?:\.\d+)?)([ \t]?[kK]\b)?/gi;
const ACCOUNTING_WORD_MONEY_PATTERN = /\([ \t]*(?:[-−][ \t]*)?(\d[\d,]*(?:\.\d+)?)([ \t]?[kK]\b)?[ \t]*(?:pesos?|pisos?|php)\b[ \t]*\)/gi;
// A number with thousands separators or two decimals reads as money even
// without a currency mark ("about 11,000", "347.33").
const ACCOUNTING_BARE_MONEY_PATTERN = /\([ \t]*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d{2})[ \t]*\)/g;
const BARE_MONEY_PATTERN = /(?<![\d.,])([-−]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d{2}))(?![\d%])/g;
// A plain 4+ digit number ("rent was 9500", "gumastos ka ng 9500") is money only
// right after a spending word; anywhere else it may be a year or a count.
const VERB_BARE_MONEY_PATTERN = new RegExp(
  String.raw`(?<=\b(?:spent|spend|spends|paid|pay|pays|cost|costs|was|were|is|are|gastos|ginastos|gumastos|nagastos|binayaran|nagbayad|bayad)` +
  String.raw`(?:\s+(?:about|around|roughly|approximately|only|just|ng|nang|mo|ka|ako|na))*\s+)` +
  String.raw`([-−]?\d{4,})(?![\d.,%/-])` +
  String.raw`(?!\s*(?:records?|days?|items?|transactions?|entries|receipts?|times|pieces|pcs|units|araw|beses|piraso)\b)`,
  "gi",
);
const ACCOUNTING_PERCENT_PATTERN = /\([ \t]*(?:[-−][ \t]*)?(\d+(?:\.\d+)?)[ \t]*%[ \t]*\)/g;
const PERCENT_PATTERN = /(?:(?<![\d.,])([-−])[ \t]*)?(\d+(?:\.\d+)?)[ \t]?%/g;

function toNumber(text: string): number {
  return Number(text.replace(/,/g, "").replace("−", "-"));
}

export function statedFigures(text: string): StatedFigure[] {
  const figures: StatedFigure[] = [];
  const moneyFigures: Array<{ start: number; figure: StatedFigure }> = [];
  const covered: Array<[number, number]> = [];

  for (const match of text.matchAll(ACCOUNTING_MONEY_PATTERN)) {
    const thousands = match[2] ? 1000 : 1;
    const start = match.index!;
    moneyFigures.push({ start, figure: { raw: match[0], value: -toNumber(match[1]!) * thousands, kind: "money" } });
    covered.push([start, start + match[0].length]);
  }
  for (const match of text.matchAll(ACCOUNTING_WORD_MONEY_PATTERN)) {
    const start = match.index!;
    moneyFigures.push({ start, figure: {
      raw: match[0], value: -toNumber(match[1]!) * (match[2] ? 1000 : 1), kind: "money",
    } });
    covered.push([start, start + match[0].length]);
  }
  for (const match of text.matchAll(MONEY_PATTERN)) {
    const start = match.index!;
    if (covered.some(([a, b]) => start >= a && start < b)) continue;
    const thousands = match[4] ? 1000 : 1;
    const negative = Boolean(match[1] || match[2]);
    const magnitude = toNumber(match[3]!) * thousands;
    moneyFigures.push({ start, figure: { raw: match[0], value: negative ? -magnitude : magnitude, kind: "money" } });
    covered.push([start, start + match[0].length]);
  }
  for (const pattern of [WORD_MONEY_PATTERN, PREFIX_WORD_MONEY_PATTERN]) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index!;
      if (covered.some(([a, b]) => start < b && start + match[0].length > a)) continue;
      moneyFigures.push({ start, figure: {
        raw: match[0], value: toNumber(match[1]!.replace(/\s/g, "")) * (match[2] ? 1000 : 1), kind: "money",
      } });
      covered.push([start, start + match[0].length]);
    }
  }
  for (const match of text.matchAll(ACCOUNTING_BARE_MONEY_PATTERN)) {
    const start = match.index!;
    if (covered.some(([a, b]) => start >= a && start < b)) continue;
    moneyFigures.push({ start, figure: { raw: match[0], value: -toNumber(match[1]!), kind: "money" } });
    covered.push([start, start + match[0].length]);
  }
  for (const match of text.matchAll(BARE_MONEY_PATTERN)) {
    const start = match.index!;
    if (covered.some(([a, b]) => start >= a && start < b)) continue;
    // A date like 2022-01-10 or a time is not money.
    if (/\d{4}-\d{2}$/.test(text.slice(Math.max(0, start - 8), start))) continue;
    moneyFigures.push({ start, figure: { raw: match[0], value: toNumber(match[1]!), kind: "money" } });
  }
  for (const match of text.matchAll(VERB_BARE_MONEY_PATTERN)) {
    const start = match.index!;
    if (covered.some(([a, b]) => start >= a && start < b)) continue;
    const value = toNumber(match[1]!);
    // "The best year was 2025" names a year.
    if (value >= 1900 && value <= 2100 && /\b(?:year|taon)\b/i.test(text.slice(Math.max(0, start - 30), start))) continue;
    moneyFigures.push({ start, figure: { raw: match[0], value, kind: "money" } });
  }
  figures.push(...moneyFigures.sort((left, right) => left.start - right.start).map(({ figure }) => figure));
  const percentFigures: Array<{ start: number; figure: StatedFigure }> = [];
  const coveredPercents: Array<[number, number]> = [];
  for (const match of text.matchAll(ACCOUNTING_PERCENT_PATTERN)) {
    const start = match.index!;
    percentFigures.push({ start, figure: { raw: match[0], value: -Number(match[1]), kind: "percent" } });
    coveredPercents.push([start, start + match[0].length]);
  }
  for (const match of text.matchAll(PERCENT_PATTERN)) {
    const start = match.index!;
    if (coveredPercents.some(([a, b]) => start >= a && start < b)) continue;
    const magnitude = Number(match[2]);
    percentFigures.push({ start, figure: { raw: match[0], value: match[1] ? -magnitude : magnitude, kind: "percent" } });
  }
  figures.push(...percentFigures.sort((left, right) => left.start - right.start).map(({ figure }) => figure));
  return figures;
}

/**
 * Every number the model was entitled to use.
 *
 * Dates and record tags are stripped first: "2022-01-10" would otherwise make
 * 2,022 (and with rounding, "PHP 2,000") look like a figure the model was
 * given, and "[ref:e343]" would vouch for PHP 343.
 */
export function knownNumbers(...sources: string[]): KnownFigure[] {
  const values = new Map<string, KnownFigure>();
  for (const raw of sources) {
    const source = raw.replace(/\b\d{4}-\d{2}(?:-\d{2})?\b/g, " ").replace(/\[(?:ref|page|fact):[^\]]*\]/g, " ");
    for (const figure of statedFigures(source)) {
      if (Number.isFinite(figure.value)) {
        const value = Object.is(figure.value, -0) ? 0 : figure.value;
        values.set(`${figure.kind}:${value}`, {
          kind: figure.kind,
          value,
        });
      }
    }
  }
  return [...values.values()];
}

/**
 * Whether a stated figure is one of the known ones, allowing the rounding a
 * person does when they speak: PHP 347 for 347.33, "about PHP 300" for 347,
 * "PHP 11k" for 11,000. It does NOT allow arithmetic — a difference or a sum
 * the model worked out itself is exactly what RULE 1 forbids.
 */
const MAX_ROUNDING_SHARE = 0.2;

export function isKnownFigure(figure: StatedFigure, known: KnownFigure[]): boolean {
  const value = Object.is(figure.value, -0) ? 0 : figure.value;
  if (figure.kind === "percent") {
    return known.some((candidate) =>
      candidate.kind === "percent"
      && Math.sign(value) === Math.sign(candidate.value)
      && Math.abs(value - candidate.value) <= 0.5);
  }
  return known.some((candidate) => {
    if (candidate.kind !== "money") return false;
    if (Math.sign(value) !== Math.sign(candidate.value)) return false;
    const diff = Math.abs(value - candidate.value);
    if (diff < 0.5 + 1e-9) return true;
    // Rounding to a round figure must stay close: PHP 1,000 for 500 is a doubling (or 500 + 500), not rounding.
    if (diff > Math.abs(candidate.value) * MAX_ROUNDING_SHARE) return false;
    const magnitude = Math.abs(value);
    if (magnitude >= 1000 && magnitude % 1000 === 0 && diff <= 500) return true;
    if (magnitude >= 100 && magnitude % 100 === 0 && diff <= 50) return true;
    if (magnitude >= 10 && magnitude % 10 === 0 && diff <= 5) return true;
    return false;
  });
}

export function unknownFigures(text: string, known: KnownFigure[]): string[] {
  return statedFigures(text)
    .filter((figure) => !isKnownFigure(figure, known))
    .map((figure) => figure.raw.trim());
}

/**
 * Removes the sentences (or bullet lines) that carry an unknown figure.
 * Keeps the rest of the answer, which is usually still the useful part.
 */
export function withoutUnknownFigures(text: string, known: KnownFigure[]): string {
  const lines = text.split("\n");
  const kept = lines
    .map((line) => {
      if (unknownFigures(line, known).length === 0) return line;
      // A bullet is one claim; drop it whole.
      if (/^\s*(?:[-*•]|\d+\.)\s/.test(line)) return null;
      // Split only where punctuation is followed by a space, so "PHP 202.67"
      // stays one sentence rather than becoming "PHP 202." and "67".
      const sentences = line.split(/(?<=[.!?])\s+/);
      const survivors = sentences.filter((sentence) => unknownFigures(sentence, known).length === 0);
      return survivors.length > 0 ? survivors.join(" ").trim() : null;
    })
    .filter((line): line is string => line !== null);
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

interface FinancialFact {
  tag: string;
  figures: KnownFigure[];
  subjects: string[];
}

const SUBJECT_STOP_WORDS = new Set((
  "the a an your you our their this that these those record records equivalent period total amount " +
  "was were are is be been have has had cost costs spent spend spending paid purchase " +
  "today todays reference against about compared compare instead versus " +
  // "That category" names no category: it must not outscore the cited category's own line.
  "category categories " +
  "from for and with before after on per as of in to at php peso pesos piso pisos"
).split(" "));

/**
 * Filipino words for the subjects context lines name in English. Without them a
 * correct Taglish claim ("kailangan mo pang benta … PHP 72,500") read as having
 * no subject, or the wrong one, and was trimmed, while "ang upa mo ay PHP 500"
 * passed unchecked whatever line the 500 came from.
 */
const FILIPINO_SUBJECTS: Record<string, string> = {
  benta: "sales", nabenta: "sales", pagbebenta: "sales", kita: "sales", kinita: "sales", kikitain: "sales",
  gastos: "expenses", gastusin: "expenses", ginastos: "expenses", nagastos: "expenses",
  kailangan: "needed", natitira: "left", natitirang: "left", kulang: "uncovered",
  upa: "rent", renta: "rent", kuryente: "electricity", tubig: "water", sahod: "wages", suweldo: "wages",
  pondo: "funds", karaniwan: "usual", karaniwang: "usual", kategorya: "category", kategoryang: "category",
  buwan: "month", buwanang: "monthly", araw: "day", linggo: "week",
  bayarin: "bills", utang: "debt", tinda: "stock", paninda: "stock",
};

function subjectWords(text: string): string[] {
  return [...new Set((text.toLowerCase().match(/[\p{L}]{3,}/gu) ?? [])
    .map((word) => FILIPINO_SUBJECTS[word] ?? word)
    .filter((word) => !SUBJECT_STOP_WORDS.has(word)))];
}

/** Fact tags bind each financial line before the context budget is applied. */
export function tagFinancialFacts(lines: readonly string[]): string[] {
  let index = 0;
  return lines.map((line) => {
    const clean = line.replace(/\[fact:[^\]]*\]/g, "").trimEnd();
    return statedFigures(clean).length > 0 ? `${clean} [fact:f${++index}]` : clean;
  });
}

function financialFacts(context: string): FinancialFact[] {
  return context.split("\n").flatMap((line, index) => {
    const figures = knownNumbers(line);
    if (figures.length === 0) return [];
    const first = statedFigures(line)[0]!;
    const prefix = line.slice(0, line.indexOf(first.raw));
    return [{ tag: line.match(/\[fact:f\d+\]/)?.[0] ?? `[fact:f${index}]`, figures, subjects: subjectWords(prefix) }];
  });
}

/** Fact tags a claim cites, including the combined "[fact:f6, f7]" and "[fact:f6, fact:f7]" forms models write. */
function citedFactTags(claim: string): string[] {
  return [...claim.matchAll(/\[fact:([^\]]*)\]/g)]
    .flatMap((match) => match[1]!.split(/[,\s]+/).map((id) => id.replace(/^fact:/, "")).filter((id) => /^f\d+$/.test(id)))
    .map((id) => `[fact:${id}]`);
}

const TRAILING_TAGS = /^[\s*_)]*(?:\[[^\]]*\][\s*_)]*)*/;

/**
 * The words that describe one figure, in order of preference:
 *
 *   1. Its own clause, since the previous figure: "with **Rent** [fact:f7]
 *      making up the largest share at PHP 9,500.00 [fact:f7]". A tag for a
 *      different fact closes the claim before it, as does a comma or dash.
 *   2. When the figure opens its clause ("…the monthly pace you need, with PHP
 *      2,670.00 recorded in sales"), the words after it, up to the next
 *      clause, tag or figure.
 *   3. The whole sentence.
 *
 * A percentage that opens its clause and is followed by "of …" names only its
 * base ("37.0% of your total recorded expenses"), not its subject, so it gets
 * none: its value still has to be in the context and in any fact it cites.
 */
function figureSubjects(
  claim: string,
  figure: StatedFigure,
  previousEnd: number,
  position: number,
  ownTags: readonly string[],
  known: (text: string) => string[],
): string[] {
  const after = claim.slice(position + figure.raw.length);
  const before = claim.slice(previousEnd, position)
    .replace(TRAILING_TAGS, (tags) => " ".repeat(tags.length))
    .replace(/\[(?:ref|page):[^\]]*\]/g, (tag) => " ".repeat(tag.length))
    .replace(/\[fact:[^\]]*\]/g, (tag) => citedFactTags(tag).every((t) => ownTags.includes(t)) ? " ".repeat(tag.length) : "|");
  const own = known(before.split(/\||(?<!\d),|,(?!\d)|[;:]|[—–]/).at(-1)!);
  if (own.length > 0) return own;
  // Its own tag already says which line it came from; words after it are commentary.
  if (ownTags.length > 0) return [];

  const rest = after.replace(TRAILING_TAGS, "");
  if (figure.kind === "percent" && /^of\b/i.test(rest)) return [];
  const next = statedFigures(rest)[0];
  const stops = [rest.search(/\[/), next ? rest.indexOf(next.raw) : -1, rest.search(/[,;:—–]|[.!?](?:\s|$)/)]
    .filter((i) => i >= 0);
  const following = known(rest.slice(0, stops.length > 0 ? Math.min(...stops) : undefined));
  return following.length > 0 ? following : known(claim);
}

function claimParts(text: string): string[] {
  return text.split("\n").flatMap((line) => /^\s*(?:[-*•]|\d+\.)\s/.test(line)
    ? [line]
    : line.split(/(?<=[.!?])\s+/));
}

/** Drops the given claims while keeping the remaining sentences in their own paragraphs. */
function withoutClaims(text: string, claims: ReadonlySet<string>): string {
  return text.split("\n")
    .map((line) => {
      const parts = claimParts(line);
      if (!parts.some((part) => claims.has(part))) return line;
      const kept = parts.filter((part) => !claims.has(part)).join(" ").trim();
      return kept.length > 0 ? kept : null;
    })
    .filter((line): line is string => line !== null)
    .join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function hypothesisClaim(text: string, figurePosition: number, figureLength: number): boolean {
  // A condition in an introductory clause does not qualify a later recorded claim.
  const masked = text.replace(/\[(?:ref|fact|page):[^\]]*\]/g, (tag) => " ".repeat(tag.length));
  const prefix = masked.slice(0, figurePosition + figureLength)
    .split(/(?<!\d),|,(?!\d)|[;:]|[—–]|\b(?:and|but|pero|at)\b/i).at(-1)!;
  const beforeFigure = prefix.slice(0, -figureLength);
  const conditional = beforeFigure.match(/\b(?:if|assum(?:e|ing)|suppose|kung|sakali|halimbawa)\s+(.*)$/i);
  if (conditional) {
    const predicate = conditional[1]!.trim().replace(/^that\s+/i, "");
    const monetaryTail = /^(?:(?:about|around|roughly|approximately|only|a|total|of|ng|nang)\s*)*$/i;
    const governed = predicate.match(/\b(?:is|are|was|were|costs?|would(?:\s+be)?|could(?:\s+be)?|might(?:\s+be)?|spend|spent|pay|paid|buy|bought|have|had|need|want|ay|gagastos|magbabayad|bibili|kailangan|gusto)\b/i);
    if (governed) {
      const subject = predicate.slice(0, governed.index).trim();
      const tail = predicate.slice(governed.index! + governed[0].length).trim();
      // The first predicate must govern this amount, rather than introduce a recap or explanation.
      if (monetaryTail.test(tail) && subject.length > 0) return true;
      if (/^(?:gagastos|magbabayad|bibili)$/i.test(governed[0])
        && /^(?:(?:ako|ka|tayo|kami|sila|siya|ko|mo|ng|nang)\s*)*$/i.test(tail)) return true;
    } else if (predicate.length === 0) return true;
  }
  if (/\bhypothetical(?:\s+(?:amount|expense|cost|purchase|funds|budget|of))*\s*$/i.test(beforeFigure)) return true;
  if (/\b(?:you mentioned|you said|sinabi mo)\b/i.test(prefix)) return true;
  if (/\b(?:was|were|spent|paid|recorded|actual|nagbayad|binayaran|ginastos|naitala)\b/i.test(prefix)) return false;
  const suffixClause = text.slice(figurePosition + figureLength).split(/\b(?:and|but|at|pero)\b|[;,]/i)[0]!;
  return /\b(?:would|could|planned|planning|balak)\b/i.test(prefix + suffixClause);
}

function unsupportedClaims(
  text: string,
  context: string,
  question: string,
  references: ReadonlyMap<string, RecordReference>,
): string[] {
  const contextKnown = knownNumbers(context);
  const questionKnown = knownNumbers(question);
  const facts = financialFacts(context);
  const allSubjects = new Set(facts.flatMap((fact) => fact.subjects));
  return claimParts(text).filter((claim) => {
    const figures = statedFigures(claim);
    if (figures.length === 0) return false;
    const citedTags = citedFactTags(claim);
    const sentenceTags = [...claim.matchAll(/\[fact:[^\]]*,[^\]]*\]/g)].flatMap((tag) => citedFactTags(tag[0]));
    if (citedTags.some((tag) => !facts.some((fact) => fact.tag === tag))) return true;
    const namedRecords = [...references].filter(([tag, record]) => claim.includes(tag)
      || (record.label.length >= 3 && claim.toLowerCase().includes(record.label.toLowerCase())));
    // statedFigures lists money before percentages; the checks below read the
    // claim left to right, so put each figure back at its place in the text.
    const taken = new Set<number>();
    const located = figures.map((figure) => {
      let position = claim.indexOf(figure.raw);
      while (taken.has(position)) position = claim.indexOf(figure.raw, position + 1);
      taken.add(position);
      return { figure, position };
    }).sort((left, right) => left.position - right.position);
    return located.some(({ figure, position }, index) => {
      const previous = located[index - 1];
      const previousEnd = previous ? previous.position + previous.figure.raw.length : 0;
      if (isKnownFigure(figure, questionKnown) && hypothesisClaim(claim, position, figure.raw.length)) return false;
      if (!isKnownFigure(figure, contextKnown)) {
        return true;
      }
      // A figure is bound to the fact tag in its own clause ("PHP 2,670.00
      // recorded in sales [fact:f13]"), not to a tag a later figure carries
      // ("Rent at PHP 19,000.00, followed by Wages at PHP 14,400.00 [fact:f9]").
      const next = located[index + 1];
      const tail = claim.slice(position + figure.raw.length, next ? next.position : undefined);
      const clauseEnd = tail.search(/(?<!\d),|,(?!\d)|[;—–]|[.!?](?:\s|$)/);
      const boundTags = citedFactTags(tail.slice(0, clauseEnd >= 0 ? clauseEnd : undefined).match(/\[fact:[^\]]*\]/)?.[0] ?? "");
      if (boundTags.length > 0
        && !facts.some((fact) => boundTags.includes(fact.tag) && isKnownFigure(figure, fact.figures))) return true;
      // A combined tag ("… 24 operating days [fact:f14, f15].") cites the whole
      // sentence, so every untagged figure in it must come from those lines.
      if (boundTags.length === 0 && sentenceTags.length > 0
        && !facts.some((fact) => sentenceTags.includes(fact.tag) && isKnownFigure(figure, fact.figures))) return true;
      const nearby = claim.slice(Math.max(0, position - 35), position).toLowerCase();
      const comparison = /\b(?:usual|average|mean|normally|share|target|gap|basis|karaniwan|average)\b/.test(nearby);
      // A figure bound to its own fact is not about a record that happens to share the sentence.
      if (figure.kind === "money" && namedRecords.length > 0 && !comparison && boundTags.length === 0) {
        const nearest = namedRecords.map(([tag, record]) => ({
          record,
          distance: Math.min(...[claim.indexOf(tag), claim.toLowerCase().indexOf(record.label.toLowerCase())]
            .filter((offset) => offset >= 0).map((offset) => Math.abs(offset - position))),
        })).sort((left, right) => left.distance - right.distance
          || right.record.label.length - left.record.label.length)[0]!;
        if (!isKnownFigure(figure, [{ kind: "money", value: nearest.record.amount }])) return true;
      }
      const candidates = facts.filter((fact) => isKnownFigure(figure, fact.figures));
      const known = (text: string) => subjectWords(text).filter((word) => allSubjects.has(word));
      const claimSubjects = figureSubjects(claim, figure, previousEnd, position, boundTags, known);
      const distinguishingSubjects = claimSubjects.filter((subject) =>
        facts.some((fact) => !fact.subjects.includes(subject)),
      );
      const requiredSubjects = distinguishingSubjects.length > 0 ? distinguishingSubjects : claimSubjects;
      if (requiredSubjects.length === 0) return false;
      // Named subjects must agree with the source line; a value alone is
      // insufficient. Among the lines that state a figure of the same kind,
      // the figure's own line has to be the best match for the words around
      // it: "Rent … expense at PHP 19,000" fits the Rent line even though
      // "expense" also names another line, while "current funds are PHP 500"
      // does not fit a line about starting funds.
      const overlap = (fact: FinancialFact) => requiredSubjects.filter((subject) => fact.subjects.includes(subject)).length;
      const best = Math.max(...facts.filter((fact) => fact.figures.some((known) => known.kind === figure.kind)).map(overlap));
      // A figure cited by its own tag may instead share a subject with that
      // line: a wordier line elsewhere ("unusual for this category") must not
      // outscore the exact line the figure came from.
      return !candidates.some((fact) => overlap(fact) === best || (boundTags.includes(fact.tag) && overlap(fact) > 0));
    });
  });
}

// ============================================================
// Tags and follow-ups
// ============================================================

const RECORD_TAG = /\[ref:([es])(\d{1,10})\]/g;
const PAGE_TAG = /\[page:([a-z-]{3,30})\]/g;
const FOLLOW_UPS_LINE = /^\s*\**\s*FOLLOW[- ]?UPS?\s*\**\s*:\s*(.*)$/im;

/** The context-side token for a record. Kept here so builder and resolver cannot disagree. */
export function recordTag(recordType: "expense" | "sales", id: number): string {
  return `[ref:${recordType === "expense" ? "e" : "s"}${id}]`;
}

export function splitFollowUps(text: string): { body: string; followUps: string[] } {
  const match = text.match(FOLLOW_UPS_LINE);
  if (!match) return { body: text.trim(), followUps: [] };
  const body = (text.slice(0, match.index) + text.slice(match.index! + match[0].length)).trim();
  const followUps = match[1]!
    .split("|")
    .map((q) => q.replace(/\[(?:ref|page|fact):[^\]]*\]/g, "").trim())
    .filter((q) => q.length >= 6 && q.length <= 90 && q.endsWith("?"));
  return { body, followUps: [...new Set(followUps)].slice(0, 3) };
}

export function resolveTags(
  text: string,
  allowed: ReadonlyMap<string, RecordReference>,
): { text: string; references: RecordReference[]; pages: PageLink[] } {
  const references = new Map<string, RecordReference>();
  const pages = new Map<PageKey, PageLink>();

  for (const match of text.matchAll(RECORD_TAG)) {
    const reference = allowed.get(match[0]);
    if (reference) references.set(match[0], reference);
  }
  for (const match of text.matchAll(PAGE_TAG)) {
    const key = match[1] as PageKey;
    if (key in PAGE_CATALOGUE) pages.set(key, { key, label: PAGE_CATALOGUE[key] });
  }

  // Every tag comes out of the prose, valid or not: the buttons carry the
  // links, and a raw "[ref:e123]" in a sentence reads as a glitch. A tag the
  // model used as a sentence's object ("check it on [page:records].") would
  // leave "check it on." behind, so the preposition goes with it.
  const cleaned = text
    .replace(/(?:\s+(?:on|at|in|via|from|to|using)(?:\s+the)?\s*)?\[(?:ref|page|fact):[^\]]*\]/gi, "")
    .replace(/[ \t]+([.,;:!?)])/g, "$1")
    .replace(/\(\s*\)/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .trim();

  return { text: cleaned, references: [...references.values()].slice(0, 8), pages: [...pages.values()].slice(0, 2) };
}

/**
 * The records are the owner's, not Fin's. The prompt says so, and the smaller
 * models still slip into "my records don't show…" when data is missing — which
 * reads as if FinSight kept its own books. A deterministic rewrite of that one
 * phrase is cheaper and surer than another retry.
 */
export function ownersRecords(text: string): string {
  return text.replace(/\b([Mm])y ((?:current |own )?)(records|data)\b/g, (_match, m: string, adjective: string) =>
    `${m === "M" ? "Your" : "your"} ${adjective}records`,
  );
}

// ============================================================
// The whole pass
// ============================================================

export const AMOUNT_FALLBACK_ANSWER =
  "I couldn't answer that without guessing at a figure your records don't show. Try asking about one record, one category, or a specific month.";

export interface GroundedAnswer extends AskResult {
  metadata: AnswerMetadata;
}

export interface GroundAnswerInput extends AskInput {
  references: ReadonlyMap<string, RecordReference>;
  actions?: ChatAction[];
  period?: string | null;
  /** Where `period` came from (aiContext's PeriodSource); absent = the default window. */
  periodSource?: "question" | "follow-up" | "breakdown" | "page" | null;
  table?: AnswerTable | null;
  basis?: AnswerBasis | null;
}

/**
 * Asks, checks, and if needed asks once more.
 *
 * `ask` is injected rather than imported so the HTTP tests that replace
 * ai.service's `askFinSight` keep exercising this whole pass.
 */
export async function groundAnswer(
  ask: (input: AskInput) => Promise<AskResult>,
  input: GroundAnswerInput,
): Promise<GroundedAnswer> {
  const { references, actions = [], period = null, periodSource = null, table = null, basis = null, ...askInput } = input;
  const baseMetadata: AnswerMetadata = { references: [], pages: [], actions, followUps: [], period, amountCheck: "passed" };
  // Optional fields appear only when set, so older answers and clients see the shape they always did.
  const extras = {
    ...(table ? { table } : {}),
    ...(basis ? { basis } : {}),
    ...(askInput.intents?.length ? { intents: askInput.intents } : {}),
  };

  const first = await ask(askInput);
  // The outage placeholder is FinSight's own sentence, not a model answer.
  if (first.provider === "unavailable") return { ...first, metadata: { ...baseMetadata, actions: [] } };

  // A numerical check alone cannot catch a false "you broke even". Only the server supplies the verdict and wording.
  if (askInput.intents?.includes("recovery")) {
    const facts: Record<string, string> = JSON.parse(askInput.context);
    const keys = [...new Set(first.answer.toLowerCase().split(/[^a-z]+/))].filter(
      (key) => key !== "verdict" && key !== "check" && Object.hasOwn(facts, key),
    );
    const selected = keys.length ? keys.slice(0, 2) : ["costs", "records"];
    const answer = [facts.verdict, ...selected.map((key) => facts[key]), facts.check].filter(Boolean).join(" ");
    return {
      answer, provider: first.provider,
      metadata: { ...baseMetadata, ...extras, trace: ["Read the monthly Recovery Target for this business."] },
    };
  }

  let draft = splitFollowUps(first.answer);
  let provider = first.provider;
  let amountCheck: AmountCheck = "passed";

  const invalidClaims = unsupportedClaims(draft.body, askInput.context, askInput.question, references);
  if (invalidClaims.length > 0) {
    const second = await ask({
      ...askInput,
      revisionNote:
        `Your previous draft contains unsupported financial claims: ${invalidClaims.join(" ")}. ` +
        "Copy the figure with its own source subject and fact or record tag from CONTEXT. " +
        "A number in the question is an owner-supplied assumption, never a recorded fact. " +
        "Label hypothetical figures conditionally. Do not add, subtract or estimate.",
    });
    if (second.provider !== "unavailable") {
      draft = splitFollowUps(second.answer);
      provider = second.provider;
      amountCheck = "revised";
    }
    const stillInvalid = new Set(unsupportedClaims(draft.body, askInput.context, askInput.question, references));
    if (stillInvalid.size > 0) {
      draft = { body: withoutClaims(draft.body, stillInvalid), followUps: draft.followUps };
      amountCheck = "trimmed";
    }
  }

  const resolved = resolveTags(draft.body, references);
  const text = ownersRecords(resolved.text.trim()) || AMOUNT_FALLBACK_ANSWER;
  const followUps = draft.followUps.filter((q) => unsupportedClaims(q, askInput.context, askInput.question, references).length === 0);

  return {
    answer: text,
    provider,
    metadata: {
      references: resolved.references,
      pages: resolved.pages,
      actions,
      followUps,
      period,
      amountCheck,
      ...extras,
      trace: answerTrace({ period, periodSource, intents: askInput.intents ?? [], amountCheck }),
    },
  };
}

const PERIOD_ORIGIN: Record<NonNullable<GroundAnswerInput["periodSource"]>, string> = {
  question: "named in your question",
  "follow-up": "carried over from your last question",
  breakdown: "the usual window for that kind of breakdown",
  page: "the period the page you asked from was showing",
};

/** Plain-words names for the work behind an answer, keyed by intent (or its prefix). */
const STEP_FOR_INTENT: [RegExp, (match: RegExpMatchArray) => string][] = [
  [/^breakdown:(expense|sales):(\w+)$/, (m) => `Totalled your ${m[1] === "sales" ? "sales" : "expenses"} by ${m[2]} in the database.`],
  [/^tool:(expense|sales)_totals:(\w+)$/, (m) => `Looked up your ${m[1] === "sales" ? "sales" : "expenses"} by ${m[2]} in the database.`],
  [/^tool:find_records$/, () => "Searched your records with the filters in your question."],
  [/^tool:compare_periods$/, () => "Compared two periods side by side."],
  [/^tool:get_budget$/, () => "Read this month's budget target."],
  [/^tool:open_findings$/, () => "Read your open flags."],
  [/^whatif:purchase$/, () => "Ran the purchase what-if on your real available funds."],
  [/^whatif:cut$/, () => "Ran the cost-cut what-if on your real category totals."],
  [/^focus:finding$/, () => "Started from the flag you opened."],
  [/^focus:record$/, () => "Started from the record you opened."],
  [/^follow-up$/, () => "Read your question as a follow-up to the one before."],
];

// Counts and dates are not checked, and a what-if amount may come from the question, so the wording says exactly that much.
const CHECK_STEP: Record<AmountCheck, string> = {
  passed: "Checked the peso amounts and percentages in the answer against your records and your question.",
  revised: "The first draft had an amount FinSight couldn't match to your records, so Fin rewrote it before you saw it.",
  trimmed: "A sentence was removed because FinSight couldn't match an amount in it to your records.",
};

/** "How Fin got this", from what the server did. Exported for tests. */
export function answerTrace(input: {
  period: string | null;
  periodSource: GroundAnswerInput["periodSource"];
  intents: string[];
  amountCheck: AmountCheck;
}): string[] {
  const steps: string[] = [];
  if (input.period) {
    steps.push(`Period: ${input.period}, ${input.periodSource ? PERIOD_ORIGIN[input.periodSource] : "named in your question"}.`);
  }
  for (const intent of new Set(input.intents)) {
    for (const [pattern, describe] of STEP_FOR_INTENT) {
      const match = intent.match(pattern);
      if (match) {
        steps.push(describe(match));
        break;
      }
    }
  }
  steps.push(CHECK_STEP[input.amountCheck]);
  return steps;
}
