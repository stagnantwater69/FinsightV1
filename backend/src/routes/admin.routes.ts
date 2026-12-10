import { Router } from "express";
import * as adminController from "../controllers/admin.controller";
import { requireAuth } from "../middleware/auth.middleware";
import { requireAdmin, requireRecentTotp } from "../middleware/admin.middleware";
import { LIMITS, limitAuthenticatedWrites, rateLimit } from "../middleware/rateLimit.middleware";
import { asyncHandler } from "../lib/asyncHandler";
import { uploadPaymentQrImage } from "../middleware/upload.middleware";

export const adminRouter = Router();

// Order matters: who you are, then whether you are an admin with MFA, before any limiter or handler.
adminRouter.use(requireAuth, requireAdmin, limitAuthenticatedWrites);

adminRouter.get("/overview", asyncHandler(adminController.overview));
adminRouter.get("/users", asyncHandler(adminController.listUsers));
adminRouter.get("/users/:id", asyncHandler(adminController.getUser));
adminRouter.patch(
  "/users/:id/status",
  requireRecentTotp,
  rateLimit(LIMITS.ADMIN_WRITE),
  asyncHandler(adminController.changeUserStatus),
);
adminRouter.get("/audit-log", asyncHandler(adminController.auditLog));
adminRouter.get("/system", asyncHandler(adminController.system));
adminRouter.get("/security/events", asyncHandler(adminController.securityEvents));
adminRouter.get("/usage", asyncHandler(adminController.usage));
adminRouter.get("/usage/ai", asyncHandler(adminController.aiUsage));

// Support replies and status changes don't change anyone's account, so no fresh code is needed.
adminRouter.get("/support/summary", asyncHandler(adminController.supportSummary));
adminRouter.get("/support/tickets", asyncHandler(adminController.listSupport));
adminRouter.get("/support/tickets/:id", asyncHandler(adminController.getSupport));
adminRouter.post("/support/tickets/:id/messages", rateLimit(LIMITS.ADMIN_WRITE), asyncHandler(adminController.replySupport));
adminRouter.patch("/support/tickets/:id/status", rateLimit(LIMITS.ADMIN_WRITE), asyncHandler(adminController.setSupportStatus));
adminRouter.post("/support/tickets/:id/read", asyncHandler(adminController.readSupport));
adminRouter.get("/admins", asyncHandler(adminController.admins));

adminRouter.get("/payments", asyncHandler(adminController.listPayments));
adminRouter.get("/payments/:id", asyncHandler(adminController.getPayment));
// POST: each view writes an audit row.
adminRouter.post("/payments/:id/proof-url", rateLimit(LIMITS.ADMIN_WRITE), asyncHandler(adminController.paymentProof));
adminRouter.post(
  "/payments/:id/approve",
  requireRecentTotp,
  rateLimit(LIMITS.ADMIN_WRITE),
  asyncHandler(adminController.approvePayment),
);
adminRouter.post("/payments/:id/reject", rateLimit(LIMITS.ADMIN_WRITE), asyncHandler(adminController.rejectPayment));
adminRouter.get("/users/:id/plan", asyncHandler(adminController.userPlan));
adminRouter.patch(
  "/users/:id/subscription",
  requireRecentTotp,
  rateLimit(LIMITS.ADMIN_WRITE),
  asyncHandler(adminController.adjustSubscription),
);
adminRouter.get("/plans", asyncHandler(adminController.plans));
adminRouter.get("/settings", asyncHandler(adminController.settings));
adminRouter.put(
  "/payment-qr/:channel",
  requireRecentTotp,
  rateLimit(LIMITS.ADMIN_WRITE),
  uploadPaymentQrImage.single("qr"),
  asyncHandler(adminController.uploadPaymentQr),
);
adminRouter.delete(
  "/payment-qr/:channel",
  requireRecentTotp,
  rateLimit(LIMITS.ADMIN_WRITE),
  asyncHandler(adminController.deletePaymentQr),
);
