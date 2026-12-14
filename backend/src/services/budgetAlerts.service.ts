import { logger } from "../config/logger";
import { prisma } from "../config/prisma";
import { ApiError } from "../lib/apiError";
import { budgetAlertCandidates, type BudgetAlertPreferences } from "../lib/budgetAlertRules";
import { resolveBusinessToday, utcDateKey } from "../lib/dates";
import { NOTIFICATION_TYPES } from "./notification.service";
import { requireOwnedBusinessContext } from "./ownedBusinessContext.service";

const preferenceFields = { thresholds: true, forecast: true, bills: true, categories: true } as const;

async function requireActiveProfile(userId: number, businessProfileId: number) {
  const { profile } = await requireOwnedBusinessContext(userId, businessProfileId);
  if (profile.archivedAt) throw new ApiError(404, "Business profile not found");
}

export async function getBudgetAlerts(userId: number, businessProfileId: number): Promise<BudgetAlertPreferences> {
  await requireActiveProfile(userId, businessProfileId);
  const saved = await prisma.budgetAlertPreference.findUnique({
    where: { businessProfileId, userId }, select: preferenceFields,
  });
  return saved ?? { thresholds: [], forecast: false, bills: false, categories: false };
}

export async function saveBudgetAlerts(userId: number, businessProfileId: number, preferences: BudgetAlertPreferences) {
  await requireActiveProfile(userId, businessProfileId);
  const { thresholds, forecast, bills, categories } = preferences;
  const data = { thresholds: [...thresholds].sort((a, b) => a - b), forecast, bills, categories, lastCheckedDate: null };
  const saved = await prisma.budgetAlertPreference.upsert({
    where: { businessProfileId_userId: { businessProfileId, userId } },
    update: data,
    create: { ...data, businessProfileId, userId },
    select: preferenceFields,
  });
  await evaluateBudgetAlerts(userId, businessProfileId);
  return saved;
}

const enabled = [{ thresholds: { isEmpty: false } }, { forecast: true }, { bills: true }];

/** Run only after commit. A notification failure must never cause a client to retry a saved expense. */
export async function evaluateBudgetAlerts(userId: number, businessProfileId: number) {
  const owner = { userId, businessProfileId };
  try {
    const preference = await prisma.budgetAlertPreference.findFirst({
      where: { ...owner, OR: enabled, businessProfile: { userId, archivedAt: null } },
      select: { ...preferenceFields, updatedAt: true },
    });
    if (!preference) return;

    // CSV commits in chunks. Its terminal transition evaluates the complete batch.
    const importing = await prisma.cSVImportBatch.findFirst({
      where: { businessProfileId, processingStatus: "PROCESSING" }, select: { id: true },
    });
    if (importing) return;

    const { getBudget } = await import("./budgetData.service.js");
    const snapshot = await getBudget(userId, businessProfileId);
    const candidates = budgetAlertCandidates(snapshot, preference);
    await prisma.$transaction(async tx => {
      // Serialize claims with the owner's mute action, keeping the preference version unchanged.
      const current = await tx.budgetAlertPreference.updateMany({
        where: { ...owner, updatedAt: preference.updatedAt, businessProfile: { userId, archivedAt: null } },
        data: { lastCheckedDate: new Date(snapshot.asOf), updatedAt: preference.updatedAt },
      });
      if (!current.count || !candidates.length) return;
      const claimed = await tx.budgetAlertEvent.createManyAndReturn({
        data: candidates.map(({ scope, rule }) => ({ ...owner, month: snapshot.month, scope, rule })),
        select: { scope: true, rule: true },
        skipDuplicates: true,
      });
      const newEvents = new Set(claimed.map(event => `${event.scope}/${event.rule}`));
      const data = candidates.flatMap(({ scope, rule, message }) =>
        message && newEvents.has(`${scope}/${rule}`)
          ? [{ ...owner, type: NOTIFICATION_TYPES.BUDGET_TARGET, message: message.slice(0, 255) }]
          : []);
      if (data.length) await tx.notification.createMany({ data });
    });
  } catch {
    logger.warn({ businessProfileId }, "budget alert evaluation failed");
  }
}

/** A worker restart or another replica can repeat the sweep without duplicating a bell notification. */
export async function checkDailyBudgetAlerts(now = new Date()) {
  const pageSize = 100;
  let after = 0;
  for (;;) {
    const rows = await prisma.budgetAlertPreference.findMany({
      where: { businessProfileId: { gt: after }, OR: enabled, businessProfile: { archivedAt: null } },
      select: {
        userId: true, businessProfileId: true, lastCheckedDate: true,
        businessProfile: { select: { timezone: true } },
      },
      take: pageSize, orderBy: { businessProfileId: "asc" },
    });
    for (const row of rows) {
      after = row.businessProfileId;
      const today = resolveBusinessToday(row.businessProfile.timezone, now);
      if (!row.lastCheckedDate || utcDateKey(row.lastCheckedDate) < utcDateKey(today)) {
        await evaluateBudgetAlerts(row.userId, row.businessProfileId);
      }
    }
    if (rows.length < pageSize) return;
  }
}
