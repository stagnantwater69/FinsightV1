import { Router } from "express";
import * as controller from "../controllers/receiptCaptureBatch.controller";
import { requireAuth, requireOwner } from "../middleware/auth.middleware";
import { asyncHandler } from "../lib/asyncHandler";
import { LIMITS, limitAuthenticatedWrites, rateLimits } from "../middleware/rateLimit.middleware";

export const receiptCaptureBatchRouter = Router();

receiptCaptureBatchRouter.use(requireAuth, requireOwner);
receiptCaptureBatchRouter.use(limitAuthenticatedWrites);
receiptCaptureBatchRouter.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

receiptCaptureBatchRouter.post(
  "/",
  rateLimits(LIMITS.SCAN_RECEIPT_BURST, LIMITS.SCAN_RECEIPT_HOURLY),
  asyncHandler(controller.create),
);
receiptCaptureBatchRouter.get("/:id", asyncHandler(controller.show));
