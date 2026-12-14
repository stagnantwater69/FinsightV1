import { Router } from "express";
import * as businessProfileController from "../controllers/businessProfile.controller";
import * as scheduleController from "../controllers/businessOperatingSchedule.controller";
import { requireAuth, requireOwner } from "../middleware/auth.middleware";
import { uploadPhoto } from "../middleware/upload.middleware";
import { asyncHandler } from "../lib/asyncHandler";
import { LIMITS, limitAuthenticatedWrites, rateLimit } from "../middleware/rateLimit.middleware";

export const businessProfileRouter = Router();

businessProfileRouter.use(requireAuth, requireOwner);
businessProfileRouter.use(limitAuthenticatedWrites);

businessProfileRouter.post("/", asyncHandler(businessProfileController.create));
businessProfileRouter.get("/", asyncHandler(businessProfileController.list));
businessProfileRouter.get("/starter-categories", businessProfileController.listStarterCategories);
businessProfileRouter.get("/:id/financial-position", asyncHandler(businessProfileController.financialPosition));
businessProfileRouter.put(
  "/:id/expense-records-completeness",
  asyncHandler(businessProfileController.putExpenseRecordsCompleteness),
);
businessProfileRouter.put("/:id/monthly-estimate", asyncHandler(businessProfileController.putMonthlyEstimate));
businessProfileRouter.put("/:id/budgets/:month", asyncHandler(businessProfileController.putBudgets));
businessProfileRouter.get("/:id", asyncHandler(businessProfileController.getOne));
businessProfileRouter.patch("/:id", asyncHandler(businessProfileController.update));
businessProfileRouter.post(
  "/:id/logo",
  rateLimit(LIMITS.PHOTO_UPLOAD),
  uploadPhoto.single("file"),
  asyncHandler(businessProfileController.uploadLogo),
);
// Soft delete only — there is deliberately no DELETE route. See
// archiveBusinessProfile for why.
businessProfileRouter.post("/:id/archive", asyncHandler(businessProfileController.archive));
businessProfileRouter.post("/:id/restore", asyncHandler(businessProfileController.restore));

// Weekly operating schedule + date overrides. Write/CRUD surface only;
// operatingCalendar.service.ts reads them.
businessProfileRouter.get("/:id/operating-schedule", asyncHandler(scheduleController.getSchedule));
businessProfileRouter.put("/:id/operating-schedule", asyncHandler(scheduleController.putSchedule));
businessProfileRouter.get("/:id/operating-overrides", asyncHandler(scheduleController.listOverrides));
businessProfileRouter.post("/:id/operating-overrides", asyncHandler(scheduleController.createOverride));
businessProfileRouter.delete("/:id/operating-overrides/:overrideId", asyncHandler(scheduleController.deleteOverride));

