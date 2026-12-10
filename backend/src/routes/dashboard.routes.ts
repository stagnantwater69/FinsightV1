import { Router } from "express";
import * as dashboardController from "../controllers/dashboard.controller";
import { requireAuth, requireOwner } from "../middleware/auth.middleware";
import { asyncHandler } from "../lib/asyncHandler";

export const dashboardRouter = Router();

dashboardRouter.use(requireAuth, requireOwner);

dashboardRouter.get("/summary", asyncHandler(dashboardController.summary));
dashboardRouter.get("/cashflow", asyncHandler(dashboardController.cashflow));
