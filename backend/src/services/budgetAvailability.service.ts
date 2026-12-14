import { Prisma } from "@prisma/client";
import { logger } from "../config/logger";
import { prisma } from "../config/prisma";
import { resolveBusinessToday, utcAddDays, utcDateKey, utcDaysInMonth, utcStartOfMonth } from "../lib/dates";
import { RUNTIME_DETECTION_CONFIG } from "./anomalyDetection/config";
import { normalizeComparisonText } from "./anomalyDetection/nearDuplicate.service";
import { comparisonIdentity } from "./anomalyDetection/recurring.service";
import { dailyCutAdvice, peso, type BudgetAdvice, type BudgetResult } from "./budget.service";
import { COUNTED_EXPENSE } from "./financialPosition.service";
import { resolveOperatingCalendar } from "./operatingCalendar.service";
import type { OwnedBusinessContext } from "./ownedBusinessContext.service";

export interface BudgetBill {
  scheduleId: number;
  categoryId: number;
  label: string;
  dueDate: string;
  amount: number;
  needsReview: boolean;
  matchingRecords?: { id: number; date: string }[];
}

export interface BudgetAvailability {
  asOf: string;
  status: "ready" | "no_budget" | "review" | "unavailable";
  daysRemaining: number;
  dayBasis: "operating" | "calendar";
  billCoverage: "included" | "disabled" | "review" | "unavailable";
  protectedAmount: number;
  billsTotal: number;
  available: number | null;
  shortfall: number | null;
  dailyAmount: number | null;
  bills: BudgetBill[];
  protectedByCategory: { categoryId: number; amount: number }[];
}

function cents(amount: number) {
  const result = Math.round(amount * 100);
  if (!Number.isSafeInteger(result)) throw new RangeError("Amount exceeds centavo precision");
  return result;
}

function pesos(amount: number) {
  if (!Number.isSafeInteger(amount) || cents(amount / 100) !== amount) throw new RangeError("Amount exceeds centavo precision");
  return amount / 100;
}

export function computeBudgetAvailability(
  budget: Pick<BudgetResult, "categories" | "asOf">,
  daysRemaining: number,
  dayBasis: BudgetAvailability["dayBasis"],
  bills: BudgetBill[],
  coverage: BudgetAvailability["billCoverage"],
): BudgetAvailability {
  const outstanding = new Map<number, number>();
  let billCents = 0;
  for (const bill of bills) {
    const amount = cents(bill.amount);
    outstanding.set(bill.categoryId, (outstanding.get(bill.categoryId) ?? 0) + amount);
    billCents += amount;
  }

  let remaining = 0;
  let protectedCents = 0;
  const protectedByCategory = budget.categories.map(line => {
    const balance = cents(line.remaining);
    remaining += balance;
    const pending = outstanding.get(line.categoryId) ?? 0;
    outstanding.delete(line.categoryId);
    // The unused fixed allocation already includes that category's scheduled bills.
    const amount = line.costBehavior === "VARIABLE" ? pending : Math.max(balance, pending);
    protectedCents += amount;
    return { categoryId: line.categoryId, amount: pesos(amount) };
  });

  const uncertain = outstanding.size > 0 || bills.some(bill => bill.needsReview);
  const billCoverage = uncertain && coverage !== "unavailable" ? "review" : coverage;
  const hasBudget = budget.categories.some(line => line.overridden || line.budget > 0);
  const status = billCoverage === "unavailable" || billCoverage === "review" ? billCoverage : hasBudget ? "ready" : "no_budget";
  const room = remaining - protectedCents;
  const available = Math.max(0, room);
  return {
    asOf: budget.asOf, daysRemaining, dayBasis, billCoverage, bills, status,
    protectedByCategory, protectedAmount: pesos(protectedCents), billsTotal: pesos(billCents),
    available: status === "ready" ? pesos(available) : null,
    shortfall: status === "ready" ? pesos(Math.max(0, -room)) : null,
    dailyAmount: status === "ready" && daysRemaining > 0 ? pesos(Math.floor(available / daysRemaining)) : null,
  };
}

interface Schedule {
  id: number;
  label: string;
  categoryId: number;
  vendor: string | null;
  intervalDays: number;
  expectedAmount: number;
  nextDueDate: Date;
  lastRecordedDate: Date | null;
  createdAt: Date;
}

interface Payment {
  id: number;
  createdAt?: Date;
  description: string;
  categoryId: number;
  vendor: string | null;
  date: Date;
  amount: number;
}

export function reconcileBudgetBills(schedules: Schedule[], records: Payment[], asOf: string, timezone = "UTC"): BudgetBill[] {
  const today = new Date(asOf);
  const start = utcStartOfMonth(today);
  const end = utcAddDays(start, utcDaysInMonth(start) - 1);
  const byIdentity = new Map<string, Payment[]>();
  for (const payment of new Map(records.map(record => [record.id, record])).values()) {
    if (payment.date > today) continue;
    const key = comparisonIdentity(payment.categoryId, payment.vendor, payment.description);
    const group = byIdentity.get(key) ?? [];
    group.push(payment);
    byIdentity.set(key, group);
  }

  const identities = schedules.map(s => comparisonIdentity(s.categoryId, s.vendor, s.label));
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const key of identities) {
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }

  const bills: BudgetBill[] = [];
  for (const [index, schedule] of schedules.entries()) {
    const key = identities[index]!;
    const declaredOn = resolveBusinessToday(timezone, schedule.createdAt);
    const matches = (byIdentity.get(key) ?? []).filter(r =>
      r.date.getTime() !== declaredOn.getTime() || !r.createdAt || r.createdAt >= schedule.createdAt);
    const unclearTiming = (r: Payment) => r.date.getTime() === declaredOn.getTime() &&
      (!r.createdAt || r.createdAt.getTime() === schedule.createdAt.getTime());
    const { id, categoryId, label, intervalDays, nextDueDate, lastRecordedDate } = schedule;
    const expected = cents(schedule.expectedAmount);
    if (expected <= 0) continue;

    function add(due: Date, evidence: Payment[], uncertain = false) {
      const needsReview = uncertain || evidence.some(unclearTiming) || duplicates.has(key) || !normalizeComparisonText(label) ||
        evidence.length > 1 || evidence.some(r => r.amount <= 0);
      const paid = !needsReview && evidence[0] ? cents(evidence[0].amount) : 0;
      if (paid >= expected) return;
      bills.push({
        scheduleId: id, categoryId, label, dueDate: utcDateKey(due), amount: pesos(expected - paid), needsReview,
        ...(evidence.length ? { matchingRecords: evidence.map(r => ({ id: r.id, date: utcDateKey(r.date) })) } : {}),
      });
    }

    if (intervalDays < 1) {
      add(nextDueDate, [], true);
      continue;
    }
    let first = nextDueDate;
    if (nextDueDate < start) {
      // Keep the arrear visible, then jump directly to this month's grid even for years-old schedules.
      add(nextDueDate, [], true);
      const cycles = Math.ceil((start.getTime() - nextDueDate.getTime()) / (intervalDays * 86_400_000));
      first = utcAddDays(nextDueDate, cycles * intervalDays);
    }
    const previous = utcAddDays(nextDueDate, -intervalDays);
    if (lastRecordedDate && previous >= start && previous <= end) {
      // The detector advances even on a partial payment. Verify the current counted record before releasing the reserve.
      const prior = matches.filter(r => r.date.getTime() === lastRecordedDate.getTime());
      const outsideCycle = lastRecordedDate <= utcAddDays(previous, -intervalDays) || lastRecordedDate >= nextDueDate;
      const earlier = matches.filter(r => r.date >= start && r.date < lastRecordedDate && r.date > declaredOn);
      const offGrid = earlier.filter(r => (previous.getTime() - r.date.getTime()) % (intervalDays * 86_400_000) !== 0);
      add(previous, [...prior, ...offGrid], !prior.length || outsideCycle || (previous >= declaredOn && lastRecordedDate < declaredOn));
      // An exact earlier installment establishes the schedule grid, including any subsequent gaps.
      for (let due = utcAddDays(previous, -intervalDays); due >= start; due = utcAddDays(due, -intervalDays)) {
        if (!earlier.some(r => r.date <= due)) break;
        const evidence = earlier.filter(r => r.date.getTime() === due.getTime());
        add(due, evidence, !evidence.length);
      }
    }

    const floor = Math.max(previous.getTime(), lastRecordedDate?.getTime() ?? 0);
    const candidates = matches.filter(r => r.date.getTime() > floor && r.date <= end &&
      (nextDueDate < declaredOn || r.date >= declaredOn));
    for (let due = first; due <= end; due = utcAddDays(due, intervalDays)) {
      // Only a date-identifiable occurrence can spend a payment. A late or early match can span two cycles.
      const evidence = candidates.filter(r => r.date.getTime() === due.getTime());
      const priorDate = utcAddDays(due, -intervalDays);
      const followingDate = utcAddDays(due, intervalDays);
      const possible = candidates.filter(r => r.date.getTime() !== due.getTime() &&
        r.date > priorDate && r.date < followingDate);
      add(due, [...evidence, ...possible], possible.length > 0);
    }
  }
  return bills.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.scheduleId - b.scheduleId);
}

async function loadBills(db: Prisma.TransactionClient, context: OwnedBusinessContext, start: Date, end: Date, today: string) {
  const scope = { businessProfileId: context.profile.id, businessProfile: { userId: context.userId } };
  const schedules = await db.recurringSchedule.findMany({
    where: { ...scope, isActive: true, OR: [{ nextDueDate: { lte: end } }, { lastRecordedDate: { not: null } }] },
    select: { id: true, categoryId: true, label: true, vendor: true, intervalDays: true, expectedAmount: true,
      nextDueDate: true, lastRecordedDate: true, createdAt: true },
  });
  const rows = schedules.filter(row => row.nextDueDate <= end || utcAddDays(row.nextDueDate, -row.intervalDays) <= end);
  if (!rows.length) return [];
  const earlyPayments = rows.flatMap(row => row.lastRecordedDate && row.lastRecordedDate < start &&
    utcAddDays(row.nextDueDate, -row.intervalDays) >= start ? [row.lastRecordedDate] : []);
  const expenses = await db.expenseRecord.findMany({
    where: { ...scope, AND: [COUNTED_EXPENSE,
      { OR: [{ date: { gte: start, lte: new Date(today) } }, { date: { in: earlyPayments } }] }],
      categoryId: { in: [...new Set(rows.map(row => row.categoryId))] } },
    select: { id: true, date: true, createdAt: true, categoryId: true, description: true, vendor: true, amount: true },
  });
  return reconcileBudgetBills(
    rows.map(row => ({ ...row, expectedAmount: Number(row.expectedAmount) })),
    expenses.map(row => ({ ...row, amount: Number(row.amount) })),
    today,
    context.profile.timezone,
  );
}

export async function getBudgetAvailability(
  context: OwnedBusinessContext,
  budget: BudgetResult,
  today: string,
  db: Prisma.TransactionClient = prisma,
): Promise<BudgetAvailability | null> {
  if (today.slice(0, 7) !== budget.month) return null;
  const start = utcStartOfMonth(new Date(today));
  const end = utcAddDays(start, budget.daysInMonth - 1);
  const daysLeft = budget.daysInMonth - budget.daysElapsed;
  const enabled = RUNTIME_DETECTION_CONFIG.featureFlags.recurring;
  try {
    const [calendar, bills] = await Promise.all([
      resolveOperatingCalendar(context.profile.id, utcAddDays(new Date(today), 1), end, db),
      enabled ? loadBills(db, context, start, end, today) : [],
    ]);
    const days = calendar ? [...calendar.values()].filter(Boolean).length : daysLeft;
    return computeBudgetAvailability(budget, days, calendar ? "operating" : "calendar", bills, enabled ? "included" : "disabled");
  } catch (error) {
    logger.warn({ err: error, businessProfileId: context.profile.id }, "budget availability failed");
    // A database error inside a transaction has aborted it; returning normally would
    // let a save's later writes fail with an unrelated error, so surface the real one.
    const dbError = error instanceof Prisma.PrismaClientKnownRequestError || error instanceof Prisma.PrismaClientUnknownRequestError;
    if (dbError && db !== prisma) throw error;
    return {
      asOf: today, daysRemaining: daysLeft, dayBasis: "calendar", status: "unavailable", billCoverage: "unavailable",
      bills: [], protectedByCategory: [], protectedAmount: 0, billsTotal: 0, dailyAmount: null, available: null, shortfall: null,
    };
  }
}

export function availabilityAdvice(budget: BudgetResult, availability: BudgetAvailability | null): BudgetAdvice[] {
  if (!availability) return budget.advice;
  return budget.advice.flatMap(tip => {
    if (tip.kind === "variable_over" || tip.kind === "variable_at_risk") {
      // Per-day cuts count the open days left, which only the availability knows.
      const line = budget.categories.find(c => c.categoryId === tip.categoryId);
      const tail = line ? dailyCutAdvice(line, budget.daysElapsed, availability.daysRemaining) : "";
      return [{ ...tip, message: tip.message + tail }];
    }
    if (tip.kind !== "on_track") return [tip];
    if (availability.available === null || availability.shortfall) return [];
    return [{
      ...tip, amount: availability.available,
      message: "You are within budget in every category. " + peso(availability.available) + " left for everyday expenses.",
    }];
  });
}
