import type { Request, Response } from "express";
import { AccountStatus, PaymentChannel, PaymentStatus, SupportTicketStatus } from "@prisma/client";
import { ApiError } from "../lib/apiError";
import { z } from "zod";
import * as adminService from "../services/admin.service";
import { aiUsageReport } from "../services/aiUsage.service";
import { securityEventCounts } from "../services/monitoring.service";
import * as paymentService from "../services/payment.service";
import { adminPaymentQrCodes, removePaymentQr, setPaymentQr } from "../services/paymentQr.service";
import * as supportService from "../services/support.service";
import { readBody, supportBody } from "../routes/support.routes";
import { planCatalogue, paymentAccounts, PAYMENT_PROOF_RETENTION_DAYS, PAYMENT_PROOF_URL_TTL_SECONDS, PLUS_REMINDER_DAYS } from "../config/plans";
import { STEP_UP_WINDOW_MS } from "../middleware/admin.middleware";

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
  const [base, subscriptions] = await Promise.all([adminService.overview(), paymentService.subscriptionOverview()]);
  res.status(200).json({ ...base, subscriptions });
}

export async function usage(_req: Request, res: Response) {
  res.status(200).json(await paymentService.usageReport());
}

export async function aiUsage(_req: Request, res: Response) {
  res.status(200).json(await aiUsageReport());
}

const supportQuery = z.object({ status: z.enum(SupportTicketStatus).optional(), cursor: id.optional() });

export async function listSupport(req: Request, res: Response) {
  res.status(200).json(await supportService.listTickets(supportQuery.parse(req.query)));
}

export async function supportSummary(_req: Request, res: Response) {
  res.status(200).json(await supportService.supportSummary());
}

export async function getSupport(req: Request, res: Response) {
  res.status(200).json(await supportService.getTicket(id.parse(req.params.id)));
}

export async function replySupport(req: Request, res: Response) {
  const body = z.object({ body: supportBody }).parse(req.body);
  res.status(201).json(
    await supportService.reply({ actorId: req.user!.id, ticketId: id.parse(req.params.id), body: body.body, requestId: requestIdOf(req) }),
  );
}

export async function setSupportStatus(req: Request, res: Response) {
  const body = z.object({ status: z.enum(SupportTicketStatus) }).parse(req.body);
  res.status(200).json(
    await supportService.setStatus({ actorId: req.user!.id, ticketId: id.parse(req.params.id), status: body.status, requestId: requestIdOf(req) }),
  );
}

export async function readSupport(req: Request, res: Response) {
  res.status(200).json(await supportService.markRead(id.parse(req.params.id), readBody.parse(req.body).upTo));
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

export async function securityEvents(_req: Request, res: Response) {
  res.status(200).json(await securityEventCounts());
}

export async function admins(_req: Request, res: Response) {
  res.status(200).json({ admins: await adminService.listAdmins() });
}

const requestIdOf = (req: Request) => (typeof req.id === "string" ? req.id : undefined);

const paymentsQuery = z.object({
  status: z.enum(PaymentStatus).default(PaymentStatus.PENDING),
  cursor: id.optional(),
});

const approveBody = z.object({
  checks: z.object({
    reference: z.boolean(),
    amount: z.boolean(),
    recipient: z.boolean(),
    date: z.boolean(),
  }),
});

const rejectBody = z.object({
  reason: z.string().trim().min(5, "Give a reason of at least 5 characters. The owner sees it.").max(500),
});

const adjustBody = z.object({
  endsAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
  reason: z.string().trim().min(5, "Give a reason of at least 5 characters.").max(500),
});

export async function listPayments(req: Request, res: Response) {
  res.status(200).json(await paymentService.listPayments(paymentsQuery.parse(req.query)));
}

export async function getPayment(req: Request, res: Response) {
  res.status(200).json(await paymentService.getPayment(id.parse(req.params.id)));
}

export async function paymentProof(req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json(
    await paymentService.paymentProofUrl({ actorId: req.user!.id, paymentId: id.parse(req.params.id), requestId: requestIdOf(req) }),
  );
}

export async function approvePayment(req: Request, res: Response) {
  const body = approveBody.parse(req.body);
  res.status(200).json(
    await paymentService.approvePayment({ actorId: req.user!.id, paymentId: id.parse(req.params.id), checks: body.checks, requestId: requestIdOf(req) }),
  );
}

const qrChannel = z.enum(PaymentChannel);

export async function uploadPaymentQr(req: Request, res: Response) {
  if (!req.file) throw new ApiError(400, "Choose a QR code image.");
  res.status(200).json(
    await setPaymentQr({ actorId: req.user!.id, channel: qrChannel.parse(req.params.channel), buffer: req.file.buffer, requestId: requestIdOf(req) }),
  );
}

export async function deletePaymentQr(req: Request, res: Response) {
  res.status(200).json(await removePaymentQr({ actorId: req.user!.id, channel: qrChannel.parse(req.params.channel), requestId: requestIdOf(req) }));
}

export async function rejectPayment(req: Request, res: Response) {
  const body = rejectBody.parse(req.body);
  res.status(200).json(
    await paymentService.rejectPayment({ actorId: req.user!.id, paymentId: id.parse(req.params.id), reason: body.reason, requestId: requestIdOf(req) }),
  );
}

export async function userPlan(req: Request, res: Response) {
  res.status(200).json(await paymentService.adminPlanUsage(id.parse(req.params.id)));
}

export async function adjustSubscription(req: Request, res: Response) {
  const body = adjustBody.parse(req.body);
  res.status(200).json(
    await paymentService.adjustSubscription({
      actorId: req.user!.id,
      userId: id.parse(req.params.id),
      endsAt: body.endsAt,
      reason: body.reason,
      requestId: requestIdOf(req),
    }),
  );
}

export async function plans(_req: Request, res: Response) {
  res.status(200).json(planCatalogue());
}

/** Read-only: what is configured, so an admin can see why owners are told what they are told. */
export async function settings(_req: Request, res: Response) {
  res.status(200).json({
    paymentAccounts: paymentAccounts(),
    paymentQr: await adminPaymentQrCodes(),
    proofRetentionDays: PAYMENT_PROOF_RETENTION_DAYS,
    proofLinkMinutes: PAYMENT_PROOF_URL_TTL_SECONDS / 60,
    stepUpMinutes: STEP_UP_WINDOW_MS / 60_000,
    reminderDays: [PLUS_REMINDER_DAYS.first, PLUS_REMINDER_DAYS.last],
  });
}
