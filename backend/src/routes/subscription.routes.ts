import { Router } from "express";
import { requireAuth } from "../middleware/auth.middleware";
import { asyncHandler } from "../lib/asyncHandler";
import { ownerUsageSummary } from "../services/usage.service";

export const subscriptionRouter = Router();

subscriptionRouter.use(requireAuth);

/** The owner's plan, this month's counters and the plan catalogue. */
subscriptionRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(await ownerUsageSummary(req.user!.id));
  }),
);
