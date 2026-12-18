import { Router } from "express";
import * as notificationController from "../controllers/notification.controller";
import { requireAuth, requireOwner } from "../middleware/auth.middleware";
import { limitAuthenticatedWrites } from "../middleware/rateLimit.middleware";
import { asyncHandler } from "../lib/asyncHandler";

export const notificationRouter = Router();

notificationRouter.use(requireAuth, requireOwner);
notificationRouter.use(limitAuthenticatedWrites);

notificationRouter.get("/", asyncHandler(notificationController.list));
notificationRouter.get("/type-counts", asyncHandler(notificationController.typeCounts));
// Declared before "/:id/read" so Express doesn't try to parse "read-all" as
// an :id and answer 400 for it.
notificationRouter.patch("/read-all", asyncHandler(notificationController.markAllRead));
notificationRouter.patch("/:id/read", asyncHandler(notificationController.markRead));
