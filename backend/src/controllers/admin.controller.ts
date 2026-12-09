import type { Request, Response } from "express";
import { AccountStatus } from "@prisma/client";
import { z } from "zod";
import * as adminService from "../services/admin.service";

const id = z.coerce.number().int().positive().max(2147483647);

const usersQuery = z.object({
  q: z.string().max(150).optional(),
  status: z.enum(AccountStatus).optional(),
  sort: z.enum(["newest", "oldest", "name"]).default("newest"),
  cursor: id.optional(),
});

const statusBody = z.object({
  status: z.enum(["ACTIVE", "SUSPENDED"]),
  reason: z.string().trim().min(5, "Give a reason of at least 5 characters.").max(500),
});

const auditQuery = z.object({
  action: z.string().max(60).optional(),
  q: z.string().max(150).optional(),
  cursor: id.optional(),
});

export async function overview(_req: Request, res: Response) {
  res.status(200).json(await adminService.overview());
}

export async function listUsers(req: Request, res: Response) {
  res.status(200).json(await adminService.listUsers(usersQuery.parse(req.query)));
}

export async function getUser(req: Request, res: Response) {
  res.status(200).json(await adminService.getUser(id.parse(req.params.id)));
}

export async function changeUserStatus(req: Request, res: Response) {
  const body = statusBody.parse(req.body);
  const user = await adminService.changeUserStatus({
    actorId: req.user!.id,
    userId: id.parse(req.params.id),
    status: body.status,
    reason: body.reason,
    requestId: typeof req.id === "string" ? req.id : undefined,
  });
  res.status(200).json(user);
}

export async function auditLog(req: Request, res: Response) {
  res.status(200).json(await adminService.listAuditLog(auditQuery.parse(req.query)));
}

export async function system(_req: Request, res: Response) {
  res.status(200).json(await adminService.systemStatus());
}

export async function admins(_req: Request, res: Response) {
  res.status(200).json({ admins: await adminService.listAdmins() });
}
