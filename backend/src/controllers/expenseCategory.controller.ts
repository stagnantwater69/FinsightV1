import type { Request, Response } from "express";
import { z } from "zod";
import * as categoryService from "../services/expenseCategory.service";
import * as categoryRuleService from "../services/categoryRule.service";
import { CATEGORY_RULE_KINDS } from "../lib/categoryRules";
import { ApiError } from "../middleware/error.middleware";

/*
 * EXPORTED for the contract tests, the same reason auth.controller.ts exports
 * its schemas: the clients' `maxLength` attributes are checked against the REAL
 * rule here rather than against a copy of it, so a widened column cannot leave
 * a form quietly truncating what the API would have accepted.
 */
// costBehavior mirrors the Prisma enum `ExpenseCostBehavior` casing exactly.
// Older clients used UNCLASSIFIED to request automatic classification.
// New clients mark an explicit Undetermined choice as owner-selected.
const costBehaviorSchema = z.enum(["FIXED", "VARIABLE", "MIXED", "UNCLASSIFIED"]);

export const createSchema = z.object({
  businessProfileId: z.number().int().positive().max(2147483647),
  name: z.string().trim().min(1).max(100),
  description: z.string().max(255).optional(),
  costBehavior: costBehaviorSchema.optional(),
  costBehaviorSetBy: z.literal("owner").optional(),
});

export const acceptSuggestionSchema = z.object({
  businessProfileId: createSchema.shape.businessProfileId,
  categoryKey: z.string().min(1).max(100),
}).strict();

export const updateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().max(255).nullable().optional(),
  costBehavior: costBehaviorSchema.optional(),
  costBehaviorSetBy: z.literal("owner").optional(),
});

function parseId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
    throw new ApiError(400, "Invalid category id");
  }
  return id;
}

export async function create(req: Request, res: Response) {
  const input = createSchema.parse(req.body);
  const category = await categoryService.createCategory(req.user!.id, input);
  res.status(201).json(category);
}

export async function acceptSuggestion(req: Request, res: Response) {
  const input = acceptSuggestionSchema.parse(req.body);
  res.status(200).json(await categoryService.acceptCategorySuggestion(req.user!.id, input));
}

export async function list(req: Request, res: Response) {
  const businessProfileId = Number(req.query.businessProfileId);
  if (!Number.isInteger(businessProfileId) || businessProfileId <= 0 || businessProfileId > 2147483647) {
    throw new ApiError(400, "businessProfileId query parameter is required");
  }
  const categories = await categoryService.listCategories(req.user!.id, businessProfileId);
  res.status(200).json(categories);
}

/** FinSight's category list, which owners pick from. */
export async function catalog(_req: Request, res: Response) {
  res.status(200).json(categoryService.categoryCatalog());
}

export async function update(req: Request, res: Response) {
  const id = parseId(req.params.id!);
  const input = updateSchema.parse(req.body);
  const category = await categoryService.updateCategory(req.user!.id, id, input);
  res.status(200).json(category);
}

export const saveRulesSchema = z.object({
  businessProfileId: z.number().int().positive().max(2147483647),
  rules: z.array(z.object({
    kind: z.enum(CATEGORY_RULE_KINDS),
    text: z.string().trim().min(1).max(255),
    vendor: z.string().trim().min(1).max(150).optional(),
    categoryId: z.number().int().positive().max(2147483647),
  // A receipt's ticked lines go in one request; provider reads stop at 100 items.
  }).refine((rule) => rule.kind !== "itemVendor" || rule.vendor !== undefined, {
    path: ["vendor"], message: "A vendor is required for an item and vendor rule",
  })).min(1).max(200),
});

function parseProfileQuery(req: Request): number {
  const businessProfileId = Number(req.query.businessProfileId);
  if (!Number.isInteger(businessProfileId) || businessProfileId <= 0 || businessProfileId > 2147483647) {
    throw new ApiError(400, "businessProfileId query parameter is required");
  }
  return businessProfileId;
}

export async function listRules(req: Request, res: Response) {
  res.status(200).json(await categoryRuleService.listCategoryRules(req.user!.id, parseProfileQuery(req)));
}

export async function saveRules(req: Request, res: Response) {
  const input = saveRulesSchema.parse(req.body);
  res.status(200).json(await categoryRuleService.saveCategoryRules(req.user!.id, input.businessProfileId, input.rules));
}

export async function deleteRule(req: Request, res: Response) {
  await categoryRuleService.deleteCategoryRule(req.user!.id, parseProfileQuery(req), parseId(req.params.id!));
  res.status(204).end();
}
