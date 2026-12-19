import { createHash } from "node:crypto";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { ApiError } from "../../lib/apiError";
import { utcAddDays } from "../../lib/dates";
import { COUNTED_EXPENSE } from "../financialPosition.service";
import type { ExpenseBehaviorResult } from "../insights.service";
import { requireOwnedBusinessContext, type OwnedBusinessContext } from "../ownedBusinessContext.service";
import { normalizeComparisonText } from "./nearDuplicate.service";

export interface ExpenseCheck {
  id: number;
  version: string;
  date: string;
  description: string;
  amount: number;
  detail: string;
}

function enrolled({ profile }: OwnedBusinessContext) {
  return !profile.archivedAt && env.ANOMALY_ISOLATION_FOREST_ENABLED &&
    env.EXPENSE_PATTERN_PILOT_PROFILE_IDS.split(",").some(id => id.trim() === String(profile.id));
}

function eligible({ profile, userId }: OwnedBusinessContext) {
  return {
    businessProfileId: profile.id,
    businessProfile: { userId, archivedAt: null },
    method: "isolation-forest", type: "ML_OUTLIER", status: "SHADOW", feedback: null,
    detectedAt: { gte: utcAddDays(new Date(), -7) },
    expenseRecord: {
      businessProfileId: profile.id, ...COUNTED_EXPENSE, largeExpenseFlag: false,
      anomalyFindings: { none: { method: { not: "isolation-forest" }, status: { not: "SUPERSEDED" } } },
    },
  } as const;
}

async function candidate(context: OwnedBusinessContext, scope: ExpenseBehaviorResult | number) {
  const criteria = eligible(context);
  const findings = await prisma.anomalyFinding.findMany({
    where: {
      ...criteria,
      ...(typeof scope === "number" ? { id: scope } : {
        expenseRecordId: { notIn: scope.unusualExpenses.map(row => row.id) },
        expenseRecord: { ...criteria.expenseRecord, date: { gte: scope.periodStart, lte: scope.periodEnd } },
      }),
    },
    select: { id: true, detectedAt: true, updatedAt: true, expenseRecordId: true },
    orderBy: [{ detectedAt: "desc" }, { id: "desc" }],
    take: 10,
  });
  if (!findings.length) return;
  const now = new Date();
  const history = await prisma.expenseRecord.findMany({
    where: {
      businessProfileId: context.profile.id, ...COUNTED_EXPENSE,
      date: { gte: utcAddDays(now, -365), lte: now },
    },
    orderBy: [{ date: "desc" }, { id: "desc" }],
    take: 2000,
    select: {
      id: true, vendor: true, date: true, categoryId: true, category: { select: { name: true } },
      description: true, amount: true, editedAt: true,
    },
  });
  if (history.length < 100) return;

  for (const finding of findings) {
    const row = history.find(entry => entry.id === finding.expenseRecordId);
    if (!row || (row.editedAt && row.editedAt > finding.detectedAt)) continue;
    const earlier = history.filter(entry => entry.date < row.date).slice(0, 100);
    if (earlier.length < 50) continue;
    const vendor = normalizeComparisonText(row.vendor);
    const named = earlier.map(entry => normalizeComparisonText(entry.vendor)).filter(Boolean);
    const count = earlier.filter(entry => entry.categoryId === row.categoryId).length;
    let detail: string;
    if (vendor && named.length >= 20 && !named.includes(vendor)) {
      detail = `We checked ${named.length} earlier expenses with supplier names. None list ${row.vendor}.`;
    } else if (count < earlier.length * 0.05) {
      detail = `${row.category.name} appeared in ${count} of the last ${earlier.length} expenses before this day.`;
    } else {
      continue;
    }
    const check = {
      id: finding.id, date: row.date.toISOString().slice(0, 10),
      description: row.description, amount: Number(row.amount), detail,
    };
    const version = createHash("sha256").update(JSON.stringify([finding.updatedAt, check])).digest("hex");
    return { check: { ...check, version }, updatedAt: finding.updatedAt, editedAt: row.editedAt };
  }
}

export async function getExpenseCheck(context: OwnedBusinessContext, behavior: ExpenseBehaviorResult) {
  if (!enrolled(context)) return;
  return (await candidate(context, behavior))?.check;
}

export async function saveExpenseCheck(userId: number, input: {
  businessProfileId: number; id: number; version: string; answer: "normal" | "unusual";
}) {
  const context = await requireOwnedBusinessContext(userId, input.businessProfileId);
  if (!enrolled(context)) throw new ApiError(404, "Expense check not found");
  const current = await candidate(context, input.id);
  const stale = new ApiError(409, "This expense check changed. Refresh Expense Insights.");
  if (!current || current.check.version !== input.version) throw stale;
  const criteria = eligible(context);
  const result = await prisma.anomalyFinding.updateMany({
    where: {
      ...criteria, id: input.id, updatedAt: current.updatedAt,
      expenseRecord: { ...criteria.expenseRecord, editedAt: current.editedAt },
    },
    data: {
      feedback: input.answer === "normal" ? "EXPECTED_TRANSACTION" : "CONFIRMED_UNUSUAL",
      reviewedAt: new Date(),
    },
  });
  if (!result.count) throw stale;
}
