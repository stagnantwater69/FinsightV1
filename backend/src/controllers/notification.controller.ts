import type { Request, Response } from "express";
import { z } from "zod";
import * as notificationService from "../services/notification.service";
import { ApiError } from "../middleware/error.middleware";
import { datePageQuerySchema } from "../lib/datePagination";

const listQuerySchema = z.object({
  businessProfileId: z.coerce.number().int().positive().max(2147483647).optional(),
});
const archiveQuerySchema = listQuerySchema.merge(datePageQuerySchema).extend({
  unreadOnly: z.enum(["true", "false"]).optional(),
});

function parseId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
    throw new ApiError(400, "Invalid notification id");
  }
  return id;
}

export async function list(req: Request, res: Response) {
  const query = archiveQuerySchema.parse(req.query);
  const { notifications, unreadCount, nextCursor } = await notificationService.listNotificationsWithUnreadCount(
    req.user!.id,
    query.businessProfileId,
    { pageSize: query.pageSize, cursor: query.cursor, unreadOnly: query.unreadOnly === "true" },
  );
  if (nextCursor) res.setHeader("X-Next-Cursor", nextCursor);
  res.setHeader("X-Unread-Count", String(unreadCount));
  res.status(200).json(notifications);
}

export async function typeCounts(req: Request, res: Response) {
  const { businessProfileId } = listQuerySchema.required().parse(req.query);
  res.status(200).json(await notificationService.notificationTypeCounts(req.user!.id, businessProfileId));
}

export async function markRead(req: Request, res: Response) {
  const id = parseId(req.params.id!);
  const notification = await notificationService.markNotificationRead(req.user!.id, id);
  res.status(200).json(notification);
}

export async function markAllRead(req: Request, res: Response) {
  const query = listQuerySchema.parse(req.query);
  const result = await notificationService.markAllNotificationsRead(req.user!.id, query.businessProfileId);
  res.status(200).json(result);
}
