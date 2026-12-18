import { ApiError } from "./apiError";
import { utcAddDays, utcDateKey, utcDaysInMonth, utcMonthKey } from "./dates";

export interface PaymentPlanTerms {
  includeInstallmentOptions?: boolean;
  purchaseAmount: number;
  installment?: {
    downPayment: number;
    paymentAmount: number;
    paymentCount: number;
    firstDueDate: string;
    upfrontFee: number;
  };
  /**
   * Instead of a lender quote: split the price into this many equal monthly
   * payments, starting a month from today, plus flat interest. An estimate.
   */
  installmentTerm?: (typeof INSTALLMENT_TERMS)[number];
  /**
   * Flat monthly interest for term estimates, in percent of the price (3 = 3%
   * of the price added to every payment). 0 when not given.
   */
  monthlyRate?: number;
  /** Flat yearly percentage on the original price, mutually exclusive with monthlyRate. */
  annualRate?: number;
  laterDate?: string;
  monthlyInflow?: number;
  /** Cash in every 7 days from today, e.g. the owner's accepted suggestion from recorded sales. */
  weeklyInflow?: number;
  minimumReserve?: number;
}

export const INSTALLMENT_TERMS = [1, 3, 6, 9, 12, 18, 24] as const;
/** The highest flat monthly rate the calculator accepts, in percent. */
export const MAX_MONTHLY_RATE = 10;
export const MAX_ANNUAL_RATE = MAX_MONTHLY_RATE * 12;

interface ScenarioPayments {
  kind: "cash" | "installments" | "later";
  payments: Map<string, bigint>;
  /** True for a term split the owner has not confirmed with a lender. */
  estimated?: boolean;
}

export interface ScheduledBill {
  nextDueDate: Date;
  intervalDays: number;
  expectedAmount: number;
  label?: string;
}

const MAX_LOOKAHEAD_MONTHS = 60;
/** Paying today alone has no last payment to end on, so look this far ahead for bills it could squeeze. */
const CASH_ONLY_LOOKAHEAD_DAYS = 60;
/** Enough bills for the page to name the one that causes a shortfall. */
const MAX_LISTED_BILLS = 20;
const DAY_MS = 86_400_000;
const MAX_SAFE_CENTAVOS = BigInt(Number.MAX_SAFE_INTEGER);
const AMOUNT_OUT_OF_RANGE = "The projected amounts are too large to compare to the nearest centavo";

function centavos(amount: number) {
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents)) throw new ApiError(400, AMOUNT_OUT_OF_RANGE);
  return BigInt(cents);
}

function pesos(amount: bigint) {
  if (amount > MAX_SAFE_CENTAVOS || amount < -MAX_SAFE_CENTAVOS) throw new ApiError(400, AMOUNT_OUT_OF_RANGE);
  const result = Number(amount) / 100;
  if (centavos(result) !== amount) throw new ApiError(400, AMOUNT_OUT_OF_RANGE);
  return result;
}

function monthStart(date: Date, offset = 0) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1));
}

function monthEnd(date: Date) {
  return utcAddDays(monthStart(date, 1), -1);
}

function installmentDueDate(first: Date, monthOffset: number) {
  const month = monthStart(first, monthOffset);
  month.setUTCDate(Math.min(first.getUTCDate(), utcDaysInMonth(month)));
  return month;
}

/**
 * Split the total in whole centavos, with any remainder on the last payment.
 */
function termEstimate(purchaseAmount: bigint, term: number, rates: PaymentPlanTerms, today: Date): ScenarioPayments {
  const count = BigInt(term);
  const annual = rates.annualRate !== undefined;
  const rateHundredths = BigInt(Math.round((rates.annualRate ?? rates.monthlyRate ?? 0) * 100));
  const scaled = purchaseAmount * rateHundredths;
  // Annual quotes are prorated for the whole term before rounding. Existing
  // monthly quotes continue to round each month's flat charge to a centavo.
  const interest = annual
    ? (scaled * count + 60_000n) / 120_000n
    : ((scaled + 5_000n) / 10_000n) * count;
  const total = purchaseAmount + interest;
  const part = total / count;
  const payments = new Map<string, bigint>();
  for (let month = 1; month <= term; month += 1) {
    const payment = month === term ? total - part * (count - 1n) : part;
    addPayment(payments, utcDateKey(installmentDueDate(today, month)), payment);
  }
  return { kind: "installments", payments, estimated: true };
}

function addPayment(payments: Map<string, bigint>, date: string, amount: bigint) {
  if (amount === 0n) return;
  payments.set(date, (payments.get(date) ?? 0n) + amount);
}

export function buildPaymentPlans(terms: PaymentPlanTerms, today: Date) {
  const asOfDate = utcDateKey(today);
  const purchaseAmount = centavos(terms.purchaseAmount);
  const options: ScenarioPayments[] = [{ kind: "cash", payments: new Map([[asOfDate, purchaseAmount]]) }];
  let latest = today;

  if (terms.installment) {
    const { firstDueDate, paymentCount, paymentAmount, downPayment, upfrontFee } = terms.installment;
    if (firstDueDate < asOfDate) throw new ApiError(400, "The first installment must be due today or later");
    const first = new Date(`${firstDueDate}T00:00:00.000Z`);
    const payments = new Map<string, bigint>();
    const monthlyPayment = centavos(paymentAmount);
    addPayment(payments, asOfDate, centavos(downPayment) + centavos(upfrontFee));
    for (let month = 0; month < paymentCount; month += 1) {
      const date = installmentDueDate(first, month);
      addPayment(payments, utcDateKey(date), monthlyPayment);
      latest = date;
    }
    options.push({ kind: "installments", payments });
  } else if (terms.installmentTerm) {
    const option = termEstimate(purchaseAmount, terms.installmentTerm, terms, today);
    options.push(option);
    latest = installmentDueDate(today, terms.installmentTerm);
  }

  if (terms.laterDate) {
    if (terms.laterDate <= asOfDate) throw new ApiError(400, "The pay-later date must be after today");
    const later = new Date(`${terms.laterDate}T00:00:00.000Z`);
    if (later > latest) latest = later;
    options.push({ kind: "later", payments: new Map([[terms.laterDate, purchaseAmount]]) });
  }

  if (options.length === 1) latest = utcAddDays(today, CASH_ONLY_LOOKAHEAD_DAYS);
  const end = monthEnd(latest);
  if (end > monthEnd(monthStart(today, MAX_LOOKAHEAD_MONTHS))) {
    throw new ApiError(400, `The last payment must fall within the next ${MAX_LOOKAHEAD_MONTHS} months`);
  }
  return {
    asOfDate,
    today,
    end,
    options,
    purchaseAmount,
    monthlyInflow: terms.monthlyInflow ?? null,
    weeklyInflow: terms.weeklyInflow ?? null,
    minimumReserve: terms.minimumReserve ?? 0,
    monthlyRate: terms.annualRate === undefined ? terms.monthlyRate ?? 0 : terms.annualRate / 12,
  };
}

function projectBills(schedules: readonly ScheduledBill[], today: Date, end: Date) {
  const payments = new Map<string, bigint>();
  const listed: { date: string; amount: bigint; label: string }[] = [];
  let count = 0;
  for (const { nextDueDate, intervalDays, expectedAmount, label = "Scheduled bill" } of schedules) {
    const amount = centavos(expectedAmount);
    if (amount <= 0n || nextDueDate > end) continue;

    if (nextDueDate < today) {
      addPayment(payments, utcDateKey(today), amount);
      listed.push({ date: utcDateKey(today), amount, label });
      count += 1;
    }
    if (intervalDays < 1) {
      if (nextDueDate >= today) {
        addPayment(payments, utcDateKey(nextDueDate), amount);
        listed.push({ date: utcDateKey(nextDueDate), amount, label });
        count += 1;
      }
      continue;
    }

    const skipped = Math.max(0, Math.ceil((today.getTime() - nextDueDate.getTime()) / (intervalDays * DAY_MS)));
    for (let due = utcAddDays(nextDueDate, skipped * intervalDays); due <= end; due = utcAddDays(due, intervalDays)) {
      addPayment(payments, utcDateKey(due), amount);
      listed.push({ date: utcDateKey(due), amount, label });
      count += 1;
    }
  }
  listed.sort((a, b) => a.date.localeCompare(b.date));
  return { count, payments, listed: listed.slice(0, MAX_LISTED_BILLS) };
}

type PaymentPlans = ReturnType<typeof buildPaymentPlans>;
type Deficit = { date: string; amount: number };

function simulateOption(
  plan: PaymentPlans,
  option: ScenarioPayments,
  startingFunds: bigint,
  billPayments: Map<string, bigint>,
) {
  let funds = startingFunds;
  let lowestFunds = funds;
  let firstShortfall: Deficit | null = null;
  let firstBelowReserve: Deficit | null = null;
  const expectedInflow = centavos(plan.monthlyInflow ?? 0);
  const weeklyInflow = centavos(plan.weeklyInflow ?? 0);
  const reserve = centavos(plan.minimumReserve);
  const months = [];
  // Cash after each change, for the chart: a step line needs only the days something moved.
  const timeline = [{ date: plan.asOfDate, funds: pesos(funds) }];

  for (let month = monthStart(plan.today); month <= plan.end; month = monthStart(month, 1)) {
    const openingFunds = funds;
    let monthlyLow = funds;
    let scheduledBills = 0n;
    let purchasePayments = 0n;
    let weeklyInflowThisMonth = 0n;
    const end = monthEnd(month);

    for (let day = month < plan.today ? plan.today : month; day <= end; day = utcAddDays(day, 1)) {
      const date = utcDateKey(day);
      const bills = billPayments.get(date) ?? 0n;
      const purchase = option.payments.get(date) ?? 0n;
      scheduledBills += bills;
      purchasePayments += purchase;
      funds -= bills + purchase;
      if (bills + purchase > 0n) timeline.push({ date, funds: pesos(funds) });
      if (funds < monthlyLow) monthlyLow = funds;
      if (funds < lowestFunds) lowestFunds = funds;
      if (funds < 0n && firstShortfall === null) firstShortfall = { date, amount: pesos(-funds) };
      if (funds < reserve && firstBelowReserve === null) firstBelowReserve = { date, amount: pesos(reserve - funds) };
      // Counted after the day's payments, so a bill on an inflow day is still checked against what was there before.
      const daysAhead = Math.round((day.getTime() - plan.today.getTime()) / DAY_MS);
      if (weeklyInflow > 0n && daysAhead > 0 && daysAhead % 7 === 0) {
        funds += weeklyInflow;
        weeklyInflowThisMonth += weeklyInflow;
        timeline.push({ date, funds: pesos(funds) });
      }
    }

    funds += expectedInflow;
    if (expectedInflow > 0n) timeline.push({ date: utcDateKey(end), funds: pesos(funds) });
    months.push({
      month: utcMonthKey(month),
      openingFunds: pesos(openingFunds),
      scheduledBills: pesos(scheduledBills),
      purchasePayments: pesos(purchasePayments),
      expectedInflow: pesos(expectedInflow + weeklyInflowThisMonth),
      closingFunds: pesos(funds),
      lowestFunds: pesos(monthlyLow),
    });
  }

  const totalCost = [...option.payments.values()].reduce((total, amount) => total + amount, 0n);
  return {
    kind: option.kind,
    estimated: option.estimated ?? false,
    totalCost: pesos(totalCost),
    dueToday: pesos(option.payments.get(plan.asOfDate) ?? 0n),
    /** Cash left the moment the purchase payment due today is made, before any bills. */
    fundsAfterDueToday: pesos(startingFunds - (option.payments.get(plan.asOfDate) ?? 0n)),
    additionalCost: pesos(totalCost - plan.purchaseAmount),
    lowestFunds: pesos(lowestFunds),
    firstShortfall,
    firstBelowReserve,
    payments: [...option.payments].map(([date, amount]) => ({ date, amount: pesos(amount) })),
    months,
    timeline,
  };
}

/** Compare terms against one business snapshot. Each minimum covers only
 * the months through that term's final bill, not the longest plan. */
export function installmentOptions(
  terms: PaymentPlanTerms, today: Date, startingFunds: number, schedules: readonly ScheduledBill[] | null,
) {
  const funds = centavos(startingFunds);
  const end = monthEnd(installmentDueDate(today, Math.max(...INSTALLMENT_TERMS)));
  const bills = projectBills(schedules ?? [], today, end);
  return INSTALLMENT_TERMS.map(term => {
    const plan = buildPaymentPlans({ ...terms, installment: undefined, laterDate: undefined, installmentTerm: term }, today);
    const option = plan.options[1]!;
    const scenario = simulateOption(plan, option, funds, bills.payments);
    const firstDue = utcDateKey(installmentDueDate(today, 1));
    const lastDue = utcDateKey(installmentDueDate(today, term));
    return {
      term, firstDue, lastDue,
      monthlyPayment: pesos(option.payments.get(firstDue) ?? 0n),
      lastPayment: pesos(option.payments.get(lastDue) ?? 0n),
      totalCost: scenario.totalCost, interest: scenario.additionalCost,
      lowestFunds: scenario.lowestFunds, firstShortfall: scenario.firstShortfall,
      firstBelowReserve: scenario.firstBelowReserve,
    };
  });
}

export function projectPaymentPlans(
  plan: PaymentPlans,
  startingFunds: number,
  schedules: readonly ScheduledBill[] | null,
  installmentsOnly = false,
) {
  const bills = projectBills(schedules ?? [], plan.today, plan.end);
  const funds = centavos(startingFunds);
  const options = installmentsOnly ? plan.options.filter(option => option.kind === "installments") : plan.options;
  const scenarios = options.map((option) => simulateOption(plan, option, funds, bills.payments));
  return {
    asOfDate: plan.asOfDate,
    projectedThrough: utcDateKey(plan.end),
    startingFunds: pesos(funds),
    monthlyInflow: plan.monthlyInflow,
    weeklyInflow: plan.weeklyInflow,
    monthlyRate: plan.monthlyRate,
    minimumReserve: plan.minimumReserve,
    scheduledBillCount: bills.count,
    recurringBillsIncluded: schedules !== null,
    upcomingBills: bills.listed.map(({ date, amount, label }) => ({ date, amount: pesos(amount), label })),
    // Searching every future purchase date is unnecessary in the installment view.
    suggestedLaterDate: installmentsOnly ? null : suggestLaterDate(plan, scenarios[0]!, funds, bills.payments),
    /** Cash if nothing is bought, over the same days, drawn behind each plan. */
    baseline: simulateOption(plan, { kind: "cash", payments: new Map() }, funds, bills.payments).timeline,
    scenarios,
  };
}

/**
 * The first day paying in full stays clear of a shortfall and the reserve to
 * the end of the projection. Only with expected inflow: without money coming
 * in, waiting moves the low point but never lifts it.
 */
function suggestLaterDate(
  plan: PaymentPlans,
  payToday: ReturnType<typeof simulateOption>,
  funds: bigint,
  billPayments: Map<string, bigint>,
) {
  if (!plan.monthlyInflow && !plan.weeklyInflow) return null;
  if (!payToday.firstShortfall && !payToday.firstBelowReserve) return null;
  for (let day = utcAddDays(plan.today, 1); day <= plan.end; day = utcAddDays(day, 1)) {
    const date = utcDateKey(day);
    const later = simulateOption(plan, { kind: "later", payments: new Map([[date, plan.purchaseAmount]]) }, funds, billPayments);
    if (!later.firstShortfall && !later.firstBelowReserve) return date;
  }
  return null;
}

/** Weeks of history the inflow suggestion reads, ending yesterday. */
export const INFLOW_SUGGESTION_WEEKS = 8;
/** Fewer weeks with records than this and the history says too little. */
export const INFLOW_SUGGESTION_MIN_WEEKS = 6;

/**
 * A cautious weekly inflow from recorded net cash per week (null for a week
 * with no records): the lower quartile of the weeks that have records, so one
 * good week does not carry the estimate.
 */
export function weeklyInflowSuggestion(weeklyNet: readonly (number | null)[]) {
  const recorded = weeklyNet.filter((week): week is number => week !== null).map(centavos);
  if (recorded.length < INFLOW_SUGGESTION_MIN_WEEKS) {
    return { available: false as const, reason: "limited_history" as const, weeksWithRecords: recorded.length };
  }
  const sorted = [...recorded].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const low = sorted[Math.floor((sorted.length - 1) / 4)]!;
  const total = recorded.reduce((sum, week) => sum + week, 0n);
  const average = total / BigInt(recorded.length);
  if (low <= 0n) {
    return { available: false as const, reason: "no_net_inflow" as const, weeksWithRecords: recorded.length, averageWeekly: pesos(average) };
  }
  return { available: true as const, weeksWithRecords: recorded.length, averageWeekly: pesos(average), suggestedWeekly: pesos(low) };
}

type Problem = { kind: "shortfall" | "reserve"; date: string; amount: number };

/**
 * Whether paying this way makes cash run short, or dip under the reserve,
 * earlier than the scheduled bills alone already would over the same months.
 * Without that comparison, any long plan looks unsafe once months of bills
 * pile up with no sales counted.
 */
function problemCaused(
  plan: PaymentPlans,
  option: ScenarioPayments,
  funds: bigint,
  bills: Map<string, bigint>,
): Problem | null {
  const withIt = simulateOption(plan, option, funds, bills);
  const without = simulateOption(plan, { kind: "later", payments: new Map() }, funds, bills);
  const earlier = (mine: Deficit | null, anyway: Deficit | null) => mine !== null && (anyway === null || mine.date < anyway.date);
  if (earlier(withIt.firstShortfall, without.firstShortfall)) return { kind: "shortfall", ...withIt.firstShortfall! };
  if (plan.minimumReserve > 0 && earlier(withIt.firstBelowReserve, without.firstBelowReserve)) {
    return { kind: "reserve", ...withIt.firstBelowReserve! };
  }
  return null;
}

/**
 * The answer to "what should I do?": pay today if that is safe; otherwise the
 * shortest term that is (the least interest that keeps cash clear); otherwise
 * wait, when expected inflow makes waiting help; otherwise not yet.
 */
export function recommendApproach(
  terms: PaymentPlanTerms,
  today: Date,
  startingFunds: number,
  schedules: readonly ScheduledBill[] | null,
  suggestedLaterDate: string | null,
) {
  const funds = centavos(startingFunds);
  const base = { ...terms, installment: undefined, installmentTerm: undefined, laterDate: undefined };
  const judge = (plan: PaymentPlans, option: ScenarioPayments) =>
    problemCaused(plan, option, funds, projectBills(schedules ?? [], plan.today, plan.end).payments);

  const cashPlan = buildPaymentPlans(base, today);
  const payToday = judge(cashPlan, cashPlan.options[0]!);
  // What the bills alone do in the next 60 days, so the page can say so when it is the real problem.
  const billsAlone = simulateOption(cashPlan, { kind: "later", payments: new Map() }, funds,
    projectBills(schedules ?? [], cashPlan.today, cashPlan.end).payments).firstShortfall;
  if (!payToday) return { kind: "cash" as const, payToday, shorterTerm: null, billsAloneShort: billsAlone };

  let shorterTerm: (Problem & { term: number }) | null = null;
  for (const term of INSTALLMENT_TERMS) {
    const plan = buildPaymentPlans({ ...base, installmentTerm: term }, today);
    const option = plan.options[1]!;
    const problem = judge(plan, option);
    if (!problem) {
      const total = [...option.payments.values()].reduce((sum, amount) => sum + amount, 0n);
      return {
        kind: "installments" as const, term,
        monthlyPayment: pesos(option.payments.values().next().value!),
        totalInterest: pesos(total - plan.purchaseAmount),
        payToday, shorterTerm, billsAloneShort: billsAlone,
      };
    }
    shorterTerm = { term, ...problem };
  }
  if (suggestedLaterDate) {
    return { kind: "later" as const, date: suggestedLaterDate, payToday, shorterTerm, billsAloneShort: billsAlone };
  }
  return { kind: "none" as const, payToday, shorterTerm, billsAloneShort: billsAlone };
}
