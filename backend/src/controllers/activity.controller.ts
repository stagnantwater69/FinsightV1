import type { Request, Response } from "express";
import { z } from "zod";
import * as activityService from "../services/activity.service";

const id = z.coerce.number().int().positive().max(2147483647);
const kind = z.enum(["EXPENSE", "SALE"]);

export const listSchema = z.object({
  businessProfileId: id,
  tab: z.enum(["all", "records"]).default("all"),
  dateFrom: z.string().datetime().optional(),
  dateTo: z.string().datetime().optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const recordHistorySchema = z.object({ businessProfileId: id, kind, recordId: id });

export const restoreLinkSchema = z.object({
  businessProfileId: id,
  kind,
  deletedRecordId: id,
  restoredRecordId: id,
});

export async function list(req: Request, res: Response) {
  const query = listSchema.parse(req.query);
  res.json(await activityService.listActivity(req.user!.id, {
    ...query,
    dateFrom: query.dateFrom ? new Date(query.dateFrom) : undefined,
    dateTo: query.dateTo ? new Date(query.dateTo) : undefined,
  }));
}

export async function recordHistory(req: Request, res: Response) {
  const query = recordHistorySchema.parse({ ...req.query, ...req.params });
  res.json(await activityService.recordHistory(req.user!.id, query.businessProfileId, query.kind, query.recordId));
}

export async function linkRestore(req: Request, res: Response) {
  const body = restoreLinkSchema.parse(req.body);
  res.json(await activityService.linkRestore(req.user!.id, body.businessProfileId, body.kind, body.deletedRecordId, body.restoredRecordId));
}
