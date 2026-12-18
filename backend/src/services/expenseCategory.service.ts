import { prisma } from "../config/prisma";
import { requireOwnedBusinessProfile } from "../lib/ownership";
import { ApiError } from "../middleware/error.middleware";
import type { ExpenseCategory, ExpenseCostBehavior } from "@prisma/client";
import {
  categoryDescription, categoryKind, EXPENSE_TAXONOMY, findExistingCategory, taxonomyEntry, taxonomyKeyForName,
  type TaxonomyCategory,
} from "../lib/expenseTaxonomy";
import { defaultCostBehavior, effectiveCostType } from "../lib/expenseCostBehavior";

interface CreateInput {
  businessProfileId: number;
  name: string;
  description?: string;
  costBehavior?: ExpenseCostBehavior;
  costBehaviorSetBy?: "owner";
}

interface UpdateInput {
  name?: string;
  description?: string | null;
  costBehavior?: ExpenseCostBehavior;
  costBehaviorSetBy?: "owner";
}

/** The owner's explicit choice, or null to let FinSight decide. */
function ownerChoice({ costBehavior: value, costBehaviorSetBy }: UpdateInput) {
  if (value === "UNCLASSIFIED" && costBehaviorSetBy === "owner") return value;
  return value === "FIXED" || value === "VARIABLE" ? value : null;
}

function toDTO(category: ExpenseCategory, businessType: string | null) {
  return {
    id: category.id,
    businessProfileId: category.businessProfileId,
    name: category.name,
    description: category.description,
    createdAt: category.createdAt,
    costBehavior: effectiveCostType(category.costBehavior, category.name, businessType, category.costBehaviorIsManual),
    /** Whether FinSight chose the cost type or the owner did. */
    costBehaviorSetBy: category.costBehaviorIsManual ? "owner" as const : "finsight" as const,
    /** "business" | "personal", read from the name — see lib/expenseTaxonomy. */
    kind: categoryKind(category.name),
    /** The report group ("Utilities"), or null for Uncategorized and older custom categories. */
    group: groupOf(category.name),
  };
}

function groupOf(name: string): string | null {
  const key = taxonomyKeyForName(name);
  return key ? taxonomyEntry(key).group : null;
}

function categoryData(input: CreateInput, businessType: string) {
  const chosen = ownerChoice(input);
  return {
    businessProfileId: input.businessProfileId,
    name: input.name,
    description: input.description,
    costBehavior: chosen ?? defaultCostBehavior(input.name, businessType),
    costBehaviorIsManual: chosen !== null,
  };
}

/**
 * Owners pick categories from FinSight's list (lib/expenseTaxonomy); they never
 * type new ones, so reports stay comparable and free of near-duplicates.
 * "Adding" a category turns on the standard one, or returns the business's
 * existing category under any of its names.
 */
export async function createCategory(userId: number, input: CreateInput) {
  const key = taxonomyKeyForName(input.name);
  if (!key) {
    throw new ApiError(400, "Choose a category from FinSight's list. Anything that doesn't fit can go under Other or Uncategorized.", {
      code: "CATEGORY_NOT_IN_LIST",
    });
  }
  return activateStandardCategory(userId, input.businessProfileId, taxonomyEntry(key), input.costBehavior, input.costBehaviorSetBy);
}

export async function acceptCategorySuggestion(
  userId: number,
  { businessProfileId, categoryKey }: { businessProfileId: number; categoryKey: string },
) {
  const entry = EXPENSE_TAXONOMY.find((item) => item.key === categoryKey && item.kind === "business");
  if (!entry) throw new ApiError(400, "Choose a standard business category.");
  return activateStandardCategory(userId, businessProfileId, entry);
}

async function activateStandardCategory(
  userId: number,
  businessProfileId: number,
  entry: TaxonomyCategory,
  costBehavior?: ExpenseCostBehavior,
  costBehaviorSetBy?: "owner",
) {
  return prisma.$transaction(async (tx) => {
    // Lock before looking for aliases so a second acceptance sees the first one's category.
    const [profile] = await tx.$queryRaw<Array<{ type: string }>>`
      SELECT "BusinessProfile_Type" AS type FROM "BusinessProfile"
      WHERE "BusinessProfile_ID" = ${businessProfileId} AND "User_ID" = ${userId}
      FOR UPDATE
    `;
    if (!profile) throw new ApiError(404, "Business profile not found");

    const categories = await tx.expenseCategory.findMany({
      where: { businessProfileId },
      orderBy: { id: "asc" },
    });
    const existing = findExistingCategory(categories, entry.key);
    if (existing) return toDTO(existing, profile.type);

    const category = await tx.expenseCategory.create({
      data: categoryData({ businessProfileId, name: entry.name, description: categoryDescription(entry), costBehavior, costBehaviorSetBy }, profile.type),
    });
    return toDTO(category, profile.type);
  });
}

export function categoryCatalog() {
  return EXPENSE_TAXONOMY.map((entry) => ({
    key: entry.key, name: entry.name, group: entry.group, kind: entry.kind, description: categoryDescription(entry),
  }));
}

export async function listCategories(userId: number, businessProfileId: number) {
  const profile = await requireOwnedBusinessProfile(userId, businessProfileId);
  const categories = await prisma.expenseCategory.findMany({
    where: { businessProfileId },
    orderBy: { name: "asc" },
  });
  return categories.map((category) => toDTO(category, profile.type));
}

export async function updateCategory(userId: number, id: number, input: UpdateInput) {
  const existing = await prisma.expenseCategory.findFirst({
    where: { id, businessProfile: { userId } },
    include: { businessProfile: { select: { type: true } } },
  });
  if (!existing) {
    throw new ApiError(404, "Expense category not found");
  }

  // Names come from FinSight's list. Older app builds resend the current name with other edits; only a change is refused.
  if (input.name !== undefined && input.name !== existing.name) {
    throw new ApiError(400, "Category names come from FinSight's list and can't be renamed.", { code: "CATEGORY_RENAME_NOT_ALLOWED" });
  }

  const businessType = existing.businessProfile.type;
  const chosen = ownerChoice(input);
  // An explicit choice sticks; "let FinSight decide" recomputes from the name.
  const automatic = input.costBehavior !== undefined ? chosen === null : !existing.costBehaviorIsManual;
  const category = await prisma.$transaction(async tx => {
    if (existing.costBehavior === "MIXED" || existing.costBehavior === "UNCLASSIFIED") {
      const previous = effectiveCostType(existing.costBehavior, existing.name, businessType, existing.costBehaviorIsManual);
      const resolvesCost = previous === "UNCLASSIFIED" && (chosen === "FIXED" || chosen === "VARIABLE");
      // Resolve only pending expenses. A saved Fixed or Variable choice always wins.
      await tx.expenseRecord.updateMany({
        where: {
          businessProfileId: existing.businessProfileId,
          categoryId: id,
          ...(resolvesCost
            ? { OR: [{ costBehaviorSnapshot: null }, { costBehaviorSnapshot: "UNCLASSIFIED" as const }] }
            : { costBehaviorSnapshot: null }),
        },
        data: { costBehaviorSnapshot: resolvesCost ? chosen : previous },
      });
    }
    return tx.expenseCategory.update({
      where: { id, businessProfileId: existing.businessProfileId },
      data: {
        description: input.description,
        costBehavior: chosen ?? (automatic ? defaultCostBehavior(existing.name, businessType) : undefined),
        costBehaviorIsManual: input.costBehavior !== undefined ? chosen !== null : undefined,
      },
    });
  });
  return toDTO(category, businessType);
}
