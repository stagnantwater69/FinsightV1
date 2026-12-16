import { Router } from "express";
import * as activityController from "../controllers/activity.controller";
import { requireAuth, requireOwner } from "../middleware/auth.middleware";
import { limitAuthenticatedWrites } from "../middleware/rateLimit.middleware";
import { asyncHandler } from "../lib/asyncHandler";

export const activityRouter = Router();

activityRouter.use(requireAuth, requireOwner);
activityRouter.use(limitAuthenticatedWrites);

activityRouter.get("/", asyncHandler(activityController.list));
activityRouter.get("/records/:kind/:recordId", asyncHandler(activityController.recordHistory));
activityRouter.post("/restores", asyncHandler(activityController.linkRestore));
