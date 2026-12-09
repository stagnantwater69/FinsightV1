import { Router } from "express";
import * as adminController from "../controllers/admin.controller";
import { requireAuth } from "../middleware/auth.middleware";
import { requireAdmin, requireRecentTotp } from "../middleware/admin.middleware";
import { LIMITS, limitAuthenticatedWrites, rateLimit } from "../middleware/rateLimit.middleware";
import { asyncHandler } from "../lib/asyncHandler";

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
adminRouter.get("/admins", asyncHandler(adminController.admins));
