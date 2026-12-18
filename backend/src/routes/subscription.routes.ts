import { Router } from "express";
import { PaymentChannel } from "@prisma/client";
import { z } from "zod";
import { requireAuth, requireOwner } from "../middleware/auth.middleware";
import { LIMITS, rateLimit } from "../middleware/rateLimit.middleware";
import { uploadPaymentProofImage } from "../middleware/upload.middleware";
import { asyncHandler } from "../lib/asyncHandler";
import { ApiError } from "../lib/apiError";
import { env } from "../config/env";
import { paymentAccounts } from "../config/plans";
import { ownerUsageSummary } from "../services/usage.service";
import { cancelOwnSubscription, listOwnPayments, setSandboxSubscription, submitPayment } from "../services/payment.service";
import { ownerPaymentQrCodes } from "../services/paymentQr.service";

export const subscriptionRouter = Router();

subscriptionRouter.use(requireAuth, requireOwner);

async function subscriptionSummary(userId: number) {
  const billingMode = env.PLUS_BILLING_MODE;
  if (billingMode === "sandbox") {
    return {
      ...await ownerUsageSummary(userId),
      billingMode,
      payments: [],
      paymentAccounts: { GOTYME: null, MAYA: null },
      paymentQr: { GOTYME: null, MAYA: null },
    };
  }

  const [summary, payments, qr] = await Promise.all([
    ownerUsageSummary(userId),
    listOwnPayments(userId),
    ownerPaymentQrCodes(),
  ]);
  const accounts = paymentAccounts();
  const paymentQr = { GOTYME: accounts.GOTYME ? qr.GOTYME : null, MAYA: accounts.MAYA ? qr.MAYA : null };
  return { ...summary, billingMode, payments, paymentAccounts: accounts, paymentQr };
}

/** The owner's plan, this month's counters, the plan catalogue, their payments and where to pay. */
subscriptionRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(await subscriptionSummary(req.user!.id));
  }),
);

subscriptionRouter.route("/sandbox")
  .all(rateLimit(LIMITS.SUBSCRIPTION_SANDBOX))
  .put(asyncHandler(async (req, res) => {
    await setSandboxSubscription(req.user!.id, true);
    res.setHeader("Cache-Control", "no-store");
    res.json(await subscriptionSummary(req.user!.id));
  }))
  .delete(asyncHandler(async (req, res) => {
    await setSandboxSubscription(req.user!.id, false);
    res.setHeader("Cache-Control", "no-store");
    res.json(await subscriptionSummary(req.user!.id));
  }));

const cancelBody = z.object({
  endsAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
  isSimulated: z.boolean(),
});

subscriptionRouter.post(
  "/cancel",
  rateLimit(LIMITS.SUBSCRIPTION_CANCEL),
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    const body = cancelBody.parse(req.body);
    await cancelOwnSubscription({ ...body, userId, requestId: typeof req.id === "string" ? req.id : undefined });
    res.setHeader("Cache-Control", "no-store");
    res.json(await subscriptionSummary(userId));
  }),
);

const paymentBody = z.object({
  channel: z.enum(PaymentChannel),
  reference: z.string().trim().min(1, "Enter the reference number.").max(40),
  // Pesos as typed, up to two decimals.
  amount: z
    .string()
    .trim()
    .regex(/^\d{1,6}(\.\d{1,2})?$/, "Enter the amount you paid in pesos with up to two decimal places.")
    .transform((value) => Math.round(Number(value) * 100))
    .refine((centavos) => centavos > 0, "Enter the amount you paid."),
  paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date you paid."),
});

/** Sends a GoTyme or Maya payment for review. multipart: channel, reference, amount, paidOn, proof. */
subscriptionRouter.post(
  "/payments",
  (_req, _res, next) => {
    if (env.PLUS_BILLING_MODE !== "manual") {
      return next(new ApiError(403, "Payment submissions are disabled in Sandbox mode."));
    }
    next();
  },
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
