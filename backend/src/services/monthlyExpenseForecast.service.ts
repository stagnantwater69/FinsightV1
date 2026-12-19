import { createHash } from "node:crypto";
import { prisma } from "../config/prisma";
import { resolveBusinessToday, utcAddDays, utcDateKey, utcDaysInMonth, utcStartOfMonth } from "../lib/dates";
import { RUNTIME_DETECTION_CONFIG } from "./anomalyDetection/config";
import { comparisonIdentity } from "./anomalyDetection/recurring.service";
import { reconcileBudgetBills } from "./budgetAvailability.service";
import { COUNTED_EXPENSE, heldExpenseWhere } from "./financialPosition.service";
import type { OwnedBusinessContext } from "./ownedBusinessContext.service";

type Payment = Parameters<typeof reconcileBudgetBills>[1][number] & { fixed: boolean; category: string };
type Schedule = Parameters<typeof reconcileBudgetBills>[0][number];
const cents = (amount: number) => Math.round(amount * 100);
const monthOf = (day: Date) => utcDateKey(day).slice(0, 7);

export function projectMonthlyExpenses(today: Date, records: Payment[], heldDates: Date[],
  schedules: Schedule[] | null, timezone: string) {
  const asOf = utcDateKey(today);
  const month = monthOf(today);
  const day = today.getUTCDate();
  const days = utcDaysInMonth(today);
  const current = records.filter(r => monthOf(r.date) === month && r.date <= today);
  const recorded = current.reduce((sum, r) => sum + cents(r.amount), 0);
  const pending = heldDates.filter(d => monthOf(d) === month).length;
  const bills = reconcileBudgetBills(schedules ?? [], records, asOf, timezone);
  const unpaid = bills.reduce((sum, bill) => sum + (bill.needsReview ? 0 : cents(bill.amount)), 0);
  const scheduled = new Set(schedules?.map(s => comparisonIdentity(s.categoryId, s.vendor, s.label)));
  const dates = new Map<string, Set<number>>();
  const groups = new Map<number, { category: string; totals: Map<string, number>; days: Set<number>; fixed: boolean; largest: number }>();
  for (const row of records) {
    if (row.date > today) continue;
    const key = monthOf(row.date);
    const logged = dates.get(key) ?? new Set<number>();
    logged.add(row.date.getUTCDate());
    dates.set(key, logged);
    if (scheduled.has(comparisonIdentity(row.categoryId, row.vendor, row.description))) continue;
    const group = groups.get(row.categoryId) ?? {
      category: row.category, totals: new Map<string, number>(), days: new Set<number>(), fixed: false, largest: 0,
    };
    const amount = cents(row.amount);
    group.totals.set(key, (group.totals.get(key) ?? 0) + amount);
    if (key === month) {
      group.days.add(row.date.getUTCDate());
      group.fixed ||= row.fixed;
      group.largest = Math.max(group.largest, amount);
    }
    groups.set(row.categoryId, group);
  }
  const held = new Set(heldDates.map(monthOf));
  const history = [...dates].filter(([key, logged]) =>
    key < month && !held.has(key) && logged.size >= 4 && Math.min(...logged) <= 10 && Math.max(...logged) >= 21,
  ).map(([key]) => key).sort().slice(-3);
  const logged = dates.get(month);
  const sparse = !logged || Math.min(...logged) > 10 || day - Math.max(...logged) > 7;
  let status = pending ? "review" : bills.some(b => b.needsReview) ? "bills"
    : day === days ? "month_end" : history.length < 2 ? "history" : sparse ? "sparse" : "ready";
  let remaining = 0;
  let largest = 0;
  let driver: string | null = null;
  let usesPace = false;
  let concentrated = false;
  let repeating = false;
  if (status === "ready") {
    for (const group of groups.values()) {
      const totals = history.map(key => group.totals.get(key) ?? 0).sort((a, b) => a - b);
      // A category must recur in two months. A single past purchase cannot set the forecast.
      const typical = totals.length === 3 ? totals[1]!
        : totals[0]! > 0 ? Math.round((totals[0]! + totals[1]!) / 2) : 0;
      const spent = group.totals.get(month) ?? 0;
      const spike = group.largest > spent / 2;
      if (!group.fixed && spike && group.largest > recorded / 3) concentrated = true;
      if (typical <= 0) continue;
      repeating = true;
      let extra = Math.max(0, typical - spent);
      if (!group.fixed && !spike && day >= 7 && group.days.size >= 4) {
        // Bound the pace by the usual monthly rate, even after a large restock.
        extra = Math.round(Math.min(spent / day, typical / days) * (days - day));
        usesPace = true;
      }
      if (extra > largest) {
        driver = group.category;
        largest = extra;
      }
      remaining += extra;
    }
    if (!repeating && unpaid === 0) status = "history";
  }
  const amount = status === "ready" || (status === "month_end" && current.length > 0)
    ? (recorded + unpaid + remaining) / 100 : null;
  const result = {
    asOf, status, amount, recorded: recorded / 100, unpaid: unpaid / 100,
    remaining: amount === null ? null : remaining / 100,
    months: history.length, pending, billsIncluded: schedules !== null,
    nextBill: bills.find(b => !b.needsReview)?.label ?? null,
    driver, usesPace, concentrated, driverAmount: largest / 100,
  };
  return { ...result, version: createHash("sha256").update(JSON.stringify(result)).digest("hex") };
}

export async function monthlyExpenseForecast(context: OwnedBusinessContext, now = new Date()) {
  const { profile } = context;
  if (profile.archivedAt) return null;
  const today = resolveBusinessToday(profile.timezone, now);
  const start = utcStartOfMonth(today);
  const from = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - 3, 1));
  const scope = { businessProfileId: profile.id, businessProfile: { userId: context.userId } };
  const data = await prisma.$transaction(async db => {
    const schedules = RUNTIME_DETECTION_CONFIG.featureFlags.recurring
      ? await db.recurringSchedule.findMany({
          where: { ...scope, isActive: true },
          select: { id: true, categoryId: true, label: true, vendor: true, intervalDays: true,
            expectedAmount: true, nextDueDate: true, lastRecordedDate: true, createdAt: true },
        }) : null;
    const rows = await db.expenseRecord.findMany({
      where: { ...scope, ...COUNTED_EXPENSE, date: { gte: from, lte: today } },
      orderBy: [{ date: "desc" }, { id: "desc" }],
      select: { id: true, categoryId: true, amount: true, date: true, createdAt: true,
        vendor: true, description: true, costBehaviorSnapshot: true, category: { select: { name: true, costBehavior: true } } },
      take: 12001,
    });
    const held = await db.expenseRecord.findMany({
      where: { ...scope, ...heldExpenseWhere(profile.id, from, utcAddDays(today, 1)) },
      select: { date: true }, take: 12001,
    });
    return { schedules, rows, held };
  }, { isolationLevel: "RepeatableRead", timeout: 15000 });
  if (data.rows.length > 12000 || data.held.length > 12000) return null;
  return projectMonthlyExpenses(today, data.rows.map(r => ({
    ...r, amount: Number(r.amount), category: r.category.name,
    fixed: (r.costBehaviorSnapshot ?? r.category.costBehavior) !== "VARIABLE",
  })), data.held.map(r => r.date), data.schedules?.map(s => ({ ...s, expectedAmount: Number(s.expectedAmount) })) ?? null, profile.timezone);
}
