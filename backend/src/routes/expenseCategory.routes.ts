import { Router } from "express";
import * as categoryController from "../controllers/expenseCategory.controller";
import { requireAuth, requireOwner } from "../middleware/auth.middleware";
import { limitAuthenticatedWrites } from "../middleware/rateLimit.middleware";
import { asyncHandler } from "../lib/asyncHandler";

export const expenseCategoryRouter = Router();

expenseCategoryRouter.use(requireAuth, requireOwner);
expenseCategoryRouter.use(limitAuthenticatedWrites);

expenseCategoryRouter.post("/", asyncHandler(categoryController.create));
expenseCategoryRouter.post("/suggestions/accept", asyncHandler(categoryController.acceptSuggestion));
expenseCategoryRouter.get("/", asyncHandler(categoryController.list));
expenseCategoryRouter.get("/catalog", asyncHandler(categoryController.catalog));
expenseCategoryRouter.patch("/:id", asyncHandler(categoryController.update));
expenseCategoryRouter.get("/rules", asyncHandler(categoryController.listRules));
expenseCategoryRouter.post("/rules", asyncHandler(categoryController.saveRules));
expenseCategoryRouter.delete("/rules/:id", asyncHandler(categoryController.deleteRule));
