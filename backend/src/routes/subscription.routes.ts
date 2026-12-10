import { Router } from "express";
import { PaymentChannel } from "@prisma/client";
import { z } from "zod";
import { requireAuth, requireOwner } from "../middleware/auth.middleware";
import { LIMITS, rateLimit } from "../middleware/rateLimit.middleware";
import { uploadPaymentProofImage } from "../middleware/upload.middleware";
import { asyncHandler } from "../lib/asyncHandler";
import { ApiError } from "../lib/apiError";
import { paymentAccounts } from "../config/plans";
import { ownerUsageSummary } from "../services/usage.service";
import { listOwnPayments, submitPayment } from "../services/payment.service";
import { ownerPaymentQrCodes } from "../services/paymentQr.service";

export const subscriptionRouter = Router();

subscriptionRouter.use(requireAuth, requireOwner);

/** The owner's plan, this month's counters, the plan catalogue, their payments and where to pay. */
subscriptionRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const [summary, payments, qr] = await Promise.all([
      ownerUsageSummary(req.user!.id),
      listOwnPayments(req.user!.id),
      ownerPaymentQrCodes(),
    ]);
    const accounts = paymentAccounts();
    // A QR is shown only beside an account that is set up.
    const paymentQr = Object.fromEntries(Object.entries(qr).map(([channel, image]) => [channel, accounts[channel as PaymentChannel] ? image : null]));
    res.json({ ...summary, payments, paymentAccounts: accounts, paymentQr });
  }),
);

const paymentBody = z.object({
  channel: z.enum(PaymentChannel),
  reference: z.string().trim().min(1, "Enter the reference number.").max(40),
  // Pesos as typed, up to two decimals.
  amount: z
    .string()
    .trim()
    .regex(/^\d{1,6}(\.\d{1,2})?$/, "Enter the amount you paid, like 99 or 99.00.")
    .transform((value) => Math.round(Number(value) * 100))
    .refine((centavos) => centavos > 0, "Enter the amount you paid."),
  paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date you paid."),
});

/** Sends a GoTyme or Maya payment for review. multipart: channel, reference, amount, paidOn, proof. */
subscriptionRouter.post(
  "/payments",
  rateLimit(LIMITS.PAYMENT_SUBMIT),
  uploadPaymentProofImage.single("proof"),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new ApiError(400, "Attach a screenshot or photo of the payment.");
    const body = paymentBody.parse(req.body);
    if (!paymentAccounts()[body.channel]) throw new ApiError(400, "That payment account isn't set up. Choose another one.");
    const payment = await submitPayment(req.user!.id, {
      channel: body.channel,
      reference: body.reference,
      amountCentavos: body.amount,
      paidOn: body.paidOn,
      proof: { buffer: req.file.buffer, mimetype: req.file.mimetype },
    });
    res.status(201).json(payment);
  }),
);
