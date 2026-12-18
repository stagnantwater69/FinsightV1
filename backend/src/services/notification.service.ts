import { prisma } from "../config/prisma";
import { ApiError } from "../middleware/error.middleware";
import { requireOwnedBusinessProfile } from "../lib/ownership";
import { formatPhpAmount } from "../lib/money";
import { dateCursorScope, decodeDateCursor, finishDatePage, type DatePageInput } from "../lib/datePagination";
import { Prisma, type Notification } from "@prisma/client";

/** Anything with the same `.notification.create(...)` shape — the default global client, or a `$transaction` callback's `tx`. */
type NotificationWriteClient = Pick<typeof prisma, "notification">;

// Matches the dictionary's own example text for Notification_Type
// ("Possible Duplicate, Needs Review, Large Expense Flag") — kept as
// Title Case strings for consistency with every other status field in
// this schema (reviewStatus, duplicateStatus, confirmationStatus, etc.),
// all of which are VARCHAR, not DB enums.
export const NOTIFICATION_TYPES = {
  POSSIBLE_DUPLICATE: "Possible Duplicate",
  LARGE_EXPENSE_FLAG: "Large Expense Flag",
  NEEDS_REVIEW: "Needs Review",
  NEEDS_CATEGORY: "Needs category",
  ANOMALY_FINDING: "Anomaly Finding",
  RECURRING_SCHEDULE: "Recurring Schedule",
  BUDGET_TARGET: "Budget Target",
  // Written by the retired Recovery Target alerts. Nothing writes it now; kept
  // so notifications already stored with this type still list and render.
  RECOVERY_TARGET: "Recovery Target",
  // [ADDED] weeklySummary.service.ts is the only writer of this type.
  WEEKLY_SUMMARY: "Weekly Summary",
  IMPORT_COMPLETE: "Import complete",
} as const;

const NOTIFICATION_LIST_LIMIT = 500;

function toDTO(notification: Notification) {
  const { message, type } = notification;
  const recordAlert = type === NOTIFICATION_TYPES.POSSIBLE_DUPLICATE || type === NOTIFICATION_TYPES.LARGE_EXPENSE_FLAG;
  return {
    id: notification.id,
    businessProfileId: notification.businessProfileId,
    expenseRecordId: notification.expenseRecordId,
    ...(notification.importBatchId != null ? { importBatchId: notification.importBatchId } : {}),
    message: recordAlert
      ? message.replace(/\(PHP (\d+(?:\.\d+)?)\)( on \d{4}-\d{2}-\d{2})$/, (_, amount: string, date: string) =>
        `(${formatPhpAmount(Number(amount))})${date}`)
      : message,
    type,
    dateCreated: notification.dateCreated,
    readStatus: notification.readStatus,
  };
}

export async function createNotification(
  userId: number,
  businessProfileId: number,
  type: string,
  message: string,
  source?: number | { importBatchId: number },
  // Optional so every existing caller (which passes the global `prisma`
  // implicitly) is unaffected; a caller that needs this write to commit
  // atomically with other writes passes its `tx` here instead.
  client: NotificationWriteClient = prisma
) {
  await client.notification.create({
    data: {
      userId, businessProfileId, type, message: message.slice(0, 255),
      ...(typeof source === "object" ? { importBatchId: source.importBatchId } : { expenseRecordId: source }),
    },
  });
}

// Keep the import signals used by the archive filter without sending messages or batch IDs.
export async function notificationTypeCounts(userId: number, businessProfileId: number) {
  await requireOwnedBusinessProfile(userId, businessProfileId);
  return prisma.$queryRaw<Array<{
    type: string; linkedImport: boolean; csvPrefix: boolean; total: number; unread: number;
  }>>`
    SELECT "Notification_Type" AS type,
           ("ImportBatch_ID" IS NOT NULL) AS "linkedImport",
           ("Notification_Message" ~* '^CSV import([^A-Za-z0-9_]|$)') AS "csvPrefix",
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE NOT "Notification_ReadStatus")::int AS unread
    FROM "Notification"
    WHERE "User_ID" = ${userId} AND "BusinessProfile_ID" = ${businessProfileId}
    GROUP BY 1, 2, 3
  `;
}

export async function listNotifications(userId: number, businessProfileId?: number, take = NOTIFICATION_LIST_LIMIT) {
  if (!Number.isInteger(take) || take < 1 || take > NOTIFICATION_LIST_LIMIT) {
    throw new ApiError(400, "Invalid notification limit");
  }
  // Verify ownership when a profile is named, so an unowned or nonexistent id
  // both give 404. Filtering on userId alone already prevented any leak — it
  // returned an empty list — but that made this the only resource in the app
  // that answered 200 where everything else answers 404, and a caller could
  // not tell "you own this and it's quiet" from "that isn't yours".
  if (businessProfileId !== undefined) {
    await requireOwnedBusinessProfile(userId, businessProfileId);
  }

  const notifications = await prisma.notification.findMany({
    where: { userId, businessProfileId },
    orderBy: [{ dateCreated: "desc" }, { id: "desc" }],
    take,
  });
  return notifications.map(toDTO);
}

/**
 * The unread badge figure, counted in the database.
 *
 * A badge counted from a fetched list can only ever be as large as that list:
 * the dashboard carries ten alerts and the bell at most 500, so an owner with
 * more unread than that saw a number lower than the truth. This is a TOTAL, so
 * unlike the list above it must never be capped.
 */
export async function countUnreadNotifications(userId: number, businessProfileId?: number) {
  if (businessProfileId !== undefined) {
    await requireOwnedBusinessProfile(userId, businessProfileId);
  }
  return prisma.notification.count({ where: { userId, businessProfileId, readStatus: false } });
}

export async function listNotificationsWithUnreadCount(
  userId: number,
  businessProfileId?: number,
  options: DatePageInput & { unreadOnly?: boolean } = {},
) {
  if (businessProfileId !== undefined) await requireOwnedBusinessProfile(userId, businessProfileId);
  const size = options.pageSize ?? NOTIFICATION_LIST_LIMIT;
  if (!Number.isInteger(size) || size < 1 || size > NOTIFICATION_LIST_LIMIT) throw new ApiError(400, "Invalid notification limit");
  // Both views can continue from the last date already loaded in All.
  const scope = dateCursorScope(["notifications", userId, businessProfileId]);
  const before = decodeDateCursor(options.cursor, scope);
  const [rows, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where: {
        userId, businessProfileId,
        ...(options.unreadOnly ? { readStatus: false } : {}),
        ...(before ? { OR: [{ dateCreated: { lt: before.at } }, { dateCreated: before.at, id: { lt: before.id } }] } : {}),
      },
      orderBy: [{ dateCreated: "desc" }, { id: "desc" }],
      take: size + 1,
    }),
    prisma.notification.count({ where: { userId, businessProfileId, readStatus: false } }),
  ]);
  const { items, nextCursor } = finishDatePage(rows, size, scope, row => row.dateCreated);
  return { notifications: items.map(toDTO), unreadCount, nextCursor };
}

export async function markNotificationRead(userId: number, id: number) {
  // The owner filter sits in the update itself: one round trip, and no gap
  // between checking whose notification it is and writing to it.
  const notification = await prisma.notification
    .update({ where: { id, userId }, data: { readStatus: true } })
    .catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
        throw new ApiError(404, "Notification not found");
      }
      throw error;
    });
  return toDTO(notification);
}

/**
 * Clears the unread badge in one call.
 *
 * A server-side updateMany rather than the client looping over ids: with a
 * few dozen unread alerts that loop is a few dozen round trips, and a partial
 * failure halfway through leaves the badge showing a count that matches
 * nothing. Here it either all clears or none of it does.
 *
 * Scoped by businessProfileId when one is given, matching listNotifications —
 * "mark all read" has to mean the same set the user is actually looking at,
 * and the bell only ever shows the active business.
 */
export async function markAllNotificationsRead(userId: number, businessProfileId?: number) {
  if (businessProfileId !== undefined) {
    await requireOwnedBusinessProfile(userId, businessProfileId);
  }

  const result = await prisma.notification.updateMany({
    where: { userId, businessProfileId, readStatus: false },
    data: { readStatus: true },
  });

  return { updated: result.count };
}
