import { Router } from "express";
import { SupportTicketCategory } from "@prisma/client";
import { z } from "zod";
import { requireAuth, requireOwner } from "../middleware/auth.middleware";
import { LIMITS, limitAuthenticatedWrites, rateLimit } from "../middleware/rateLimit.middleware";
import { asyncHandler } from "../lib/asyncHandler";
import * as support from "../services/support.service";

export const supportRouter = Router();

supportRouter.use(requireAuth, requireOwner, limitAuthenticatedWrites);

const id = z.coerce.number().int().positive().max(2147483647);
export const supportBody = z.string().trim().min(1, "Write a message.").max(4000, "Keep it under 4,000 characters.");
const ticketBody = z.object({
  subject: z.string().trim().min(1, "Add a short subject.").max(120, "Keep the subject under 120 characters."),
  category: z.enum(SupportTicketCategory),
  body: supportBody,
});
export const readBody = z.object({ upTo: id });

supportRouter.get(
  "/tickets",
  asyncHandler(async (req, res) => {
    res.json({ tickets: await support.listOwnTickets(req.user!.id) });
  }),
);

supportRouter.get(
  "/summary",
  asyncHandler(async (req, res) => {
    res.json(await support.ownSummary(req.user!.id));
  }),
);

supportRouter.post(
  "/tickets",
  rateLimit(LIMITS.SUPPORT_TICKET),
  asyncHandler(async (req, res) => {
    res.status(201).json(await support.createTicket(req.user!.id, ticketBody.parse(req.body)));
  }),
);

supportRouter.get(
  "/tickets/:id",
  asyncHandler(async (req, res) => {
    res.json(await support.getOwnTicket(req.user!.id, id.parse(req.params.id)));
  }),
);

supportRouter.post(
  "/tickets/:id/messages",
  rateLimit(LIMITS.SUPPORT_MESSAGE),
  asyncHandler(async (req, res) => {
    const body = z.object({ body: supportBody }).parse(req.body);
    res.status(201).json(await support.addOwnMessage(req.user!.id, id.parse(req.params.id), body.body));
  }),
);

supportRouter.post(
  "/tickets/:id/read",
  asyncHandler(async (req, res) => {
    res.json(await support.markOwnRead(req.user!.id, id.parse(req.params.id), readBody.parse(req.body).upTo));
  }),
);
