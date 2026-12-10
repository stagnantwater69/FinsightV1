import { Router } from "express";
import * as expenseRecordController from "../controllers/expenseRecord.controller";
import { requireAuth, requireOwner } from "../middleware/auth.middleware";
import { limitAuthenticatedWrites } from "../middleware/rateLimit.middleware";
import { asyncHandler } from "../lib/asyncHandler";

export const expenseRecordRouter = Router();

expenseRecordRouter.use(requireAuth, requireOwner);
expenseRecordRouter.use(limitAuthenticatedWrites);

expenseRecordRouter.post("/", asyncHandler(expenseRecordController.create));
expenseRecordRouter.get("/:id", asyncHandler(expenseRecordController.getOne));
expenseRecordRouter.patch("/:id", asyncHandler(expenseRecordController.update));
expenseRecordRouter.delete("/:id", asyncHandler(expenseRecordController.remove));
