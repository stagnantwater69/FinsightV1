import type { Request, Response } from "express";
import { z } from "zod";
import * as businessProfileService from "../services/businessProfile.service";
import * as financialPositionService from "../services/financialPosition.service";
import { logger } from "../config/logger";
import { monthlyExpenseForecast } from "../services/monthlyExpenseForecast.service";
import { requireOwnedBusinessContext } from "../services/ownedBusinessContext.service";
import { ApiError } from "../middleware/error.middleware";
import { nonnegativeMoneyAmountSchema } from "../lib/money";
import { starterCategoriesFor } from "../lib/starterCategories";
import { MONTH_KEY_PATTERN } from "../lib/reportingPeriod";
import * as budgetDataService from "../services/budgetData.service";
import { budgetPlanSchema } from "../services/budgetPlan.service";

/*
 * EXPORTED for the contract tests, the same reason auth.controller.ts exports
 * its schemas: the clients' `maxLength` attributes are checked against the REAL
 * rule here rather than against a copy of it, so a widened column cannot leave
 * a form quietly truncating what the API would have accepted.
 */
// Intl.supportedValuesOf("timeZone") returns the full IANA tz database as
// known to the running Node/ICU build. Validating against it (rather than a
// regex) means we can never accept a fixed numeric offset like "+08:00" —
// only real zone identifiers, per the "never apply a fixed offset" rule.
const IANA_TIME_ZONES = new Set(Intl.supportedValuesOf("timeZone"));

const timezoneSchema = z
  .string()
  .refine((tz) => IANA_TIME_ZONES.has(tz), { message: "Invalid IANA timezone identifier" });

const businessTypeSchema = z.string().trim().min(1).max(100);

const businessProfileFields = z.object({
  name: z.string().trim().min(1).max(150),
  type: businessTypeSchema,
  availableFunds: nonnegativeMoneyAmountSchema,
  // Null is "I'm not sure yet": an explicit unknown, never stored as 0.
  expectedMonthlyExpenses: nonnegativeMoneyAmountSchema.nullable(),
  operatingDays: z.number().int().min(1).max(31),
  largeExpenseThresholdPercent: z.number().finite().positive().max(999.99)
    .refine((value) => /^\d+(?:\.\d{1,2})?$/.test(value.toString()), {
      message: "Percentage can have at most 2 decimal places",
    }).optional(),
  timezone: timezoneSchema.optional(),
});

export const createSchema = businessProfileFields.extend({
  starterCategoryKeys: z.array(z.string().min(1).max(50)).max(20).optional(),
});

export const updateSchema = businessProfileFields.partial();

function parseId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
    throw new ApiError(400, "Invalid business profile id");
  }
  return id;
}

export async function create(req: Request, res: Response) {
  const input = createSchema.parse(req.body);
  const profile = await businessProfileService.createBusinessProfile(req.user!.id, input);
  res.status(201).json(profile);
}

export function listStarterCategories(req: Request, res: Response) {
  const type = businessTypeSchema.parse(req.query.type);
  res.status(200).json({ categories: starterCategoriesFor(type) });
}

// Archived profiles are hidden by default so the switcher stays clean; the
// flag is how the "archived businesses" view gets at them.
const listQuerySchema = z.object({
  includeArchived: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});

export async function list(req: Request, res: Response) {
  const query = listQuerySchema.parse(req.query);
  const profiles = await businessProfileService.listBusinessProfiles(req.user!.id, query.includeArchived);
  res.status(200).json(profiles);
}

export async function getOne(req: Request, res: Response) {
  const id = parseId(req.params.id!);
  const profile = await businessProfileService.getBusinessProfile(req.user!.id, id);
  res.status(200).json(profile);
}

export async function update(req: Request, res: Response) {
  const id = parseId(req.params.id!);
  const input = updateSchema.parse(req.body);
  const profile = await businessProfileService.updateBusinessProfile(req.user!.id, id, input);
  res.status(200).json(profile);
}

export async function financialPosition(req: Request, res: Response) {
  const id = parseId(req.params.id!);
  if (req.query.forecast === "1") {
    const context = await requireOwnedBusinessContext(req.user!.id, id);
    const now = new Date();
    const [position, forecast] = await Promise.all([
      financialPositionService.getFinancialPositionForOwnedBusiness(context, now),
      monthlyExpenseForecast(context, now).catch(() => {
        logger.warn("Monthly expense forecast unavailable");
        return null;
      }),
    ]);
    res.status(200).json({ ...position, forecast });
    return;
  }
  const position = await financialPositionService.getFinancialPosition(req.user!.id, id);
  res.status(200).json(position);
}

export const expenseRecordsCompletenessSchema = z.object({
  completeThroughMonth: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "completeThroughMonth must be in YYYY-MM format")
    .nullable(),
  noExpensesConfirmed: z.boolean().optional(),
  replacing: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "replacing must be in YYYY-MM format").optional(),
  restoreConfirmedAt: z.string().datetime().optional(),
}).strict();

export async function putExpenseRecordsCompleteness(req: Request, res: Response) {
  const id = parseId(req.params.id!);
  const { completeThroughMonth, ...options } = expenseRecordsCompletenessSchema.parse(req.body);
  await businessProfileService.updateExpenseRecordsCompleteness(req.user!.id, id, completeThroughMonth, options);
  const position = await financialPositionService.getFinancialPosition(req.user!.id, id);
  res.status(200).json(position);
}

const monthKeySchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Month must be in YYYY-MM format");

export const monthlyEstimateSchema = z.union([
  z.object({
    month: monthKeySchema,
    includesAllExpenses: z.literal(true),
    expectedAmount: nonnegativeMoneyAmountSchema,
    noExpensesConfirmed: z.boolean().optional(),
  }).strict(),
  z.object({
    restore: z.object({
      replacingSourceMonth: monthKeySchema,
      amount: nonnegativeMoneyAmountSchema.nullable(),
      sourceMonth: monthKeySchema.nullable(),
    }).strict(),
  }).strict(),
]);

/** Adopt a finished month's confirmed expenses as the estimate, or undo that. Answers the new position. */
export async function putMonthlyEstimate(req: Request, res: Response) {
  const id = parseId(req.params.id!);
  const body = monthlyEstimateSchema.parse(req.body);
  if ("restore" in body) {
    await businessProfileService.restoreEstimate(req.user!.id, id, body.restore);
  } else {
    await businessProfileService.adoptEstimateFromMonth(req.user!.id, id, body);
  }
  const position = await financialPositionService.getFinancialPosition(req.user!.id, id);
  res.status(200).json(position);
}

export async function archive(req: Request, res: Response) {
  const id = parseId(req.params.id!);
  const profile = await businessProfileService.archiveBusinessProfile(req.user!.id, id);
  res.status(200).json(profile);
}

export async function restore(req: Request, res: Response) {
  const id = parseId(req.params.id!);
  const profile = await businessProfileService.restoreBusinessProfile(req.user!.id, id);
  res.status(200).json(profile);
}

export async function uploadLogo(req: Request, res: Response) {
  const id = parseId(req.params.id!);
  if (!req.file) {
    throw new ApiError(400, "Photo file is required");
  }
  const profile = await businessProfileService.updateBusinessLogo(
    req.user!.id,
    id,
    req.file.buffer,
    req.file.mimetype,
    req.file.originalname,
  );
  res.status(200).json(profile);
}

export const putBudgetsSchema = z
  .object({
    plan: budgetPlanSchema.optional(),
    expectedRevision: z.number().int().min(0).max(2147483647).optional(),
    requestId: z.string().trim().min(8).max(100).optional(),
    categories: z
      .array(
        z.object({
          categoryId: z.number().int().positive().max(2147483647),
          amount: nonnegativeMoneyAmountSchema.nullable(),
        }).strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();

export async function putBudgets(req: Request, res: Response) {
  const id = parseId(req.params.id!);
  const month = req.params.month!;
  if (!MONTH_KEY_PATTERN.test(month)) throw new ApiError(400, "month must be YYYY-MM");
  const body = putBudgetsSchema.parse(req.body);
  const { plan, expectedRevision, requestId } = body;
  if (plan && (expectedRevision === undefined || !requestId)) {
    throw new ApiError(400, "Preview your changes before saving the budget.");
  }
  await budgetDataService.saveBudgets(req.user!.id, id, month, body.categories, {
    operation: plan?.kind === "transfer" ? "transfer" : plan ? "goal" : "edit",
    expectedRevision, requestId, plan,
  });
  res.status(200).json(await budgetDataService.getBudget(req.user!.id, id));
}
