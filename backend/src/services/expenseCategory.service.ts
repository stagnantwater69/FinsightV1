import { prisma } from "../config/prisma";
import { requireOwnedBusinessProfile } from "../lib/ownership";
import { ApiError } from "../middleware/error.middleware";
import type { ExpenseCategory, ExpenseCostBehavior } from "@prisma/client";
import { categoryDescription, categoryKind, EXPENSE_TAXONOMY, findExistingCategory } from "../lib/expenseTaxonomy";
import { defaultCostBehavior, effectiveCostType } from "../lib/expenseCostBehavior";

interface CreateInput {
  businessProfileId: number;
  name: string;
  description?: string;
  /** FIXED or VARIABLE is the owner's choice; omitted, MIXED or UNCLASSIFIED lets FinSight set it. */
  costBehavior?: ExpenseCostBehavior;
}

interface UpdateInput {
  name?: string;
  description?: string | null;
  costBehavior?: ExpenseCostBehavior;
}

/** The owner's explicit choice, or null to let FinSight decide. */
function ownerChoice(value: ExpenseCostBehavior | undefined): "FIXED" | "VARIABLE" | null {
  return value === "FIXED" || value === "VARIABLE" ? value : null;
}

function toDTO(category: ExpenseCategory, businessType: string | null) {
  return {
    id: category.id,
    businessProfileId: category.businessProfileId,
    name: category.name,
    description: category.description,
    createdAt: category.createdAt,
    costBehavior: effectiveCostType(category.costBehavior, category.name, businessType),
    /** Whether FinSight chose the cost type or the owner did. */
    costBehaviorSetBy: category.costBehaviorIsManual ? "owner" as const : "finsight" as const,
    /** "business" | "personal", read from the name — see lib/expenseTaxonomy. */
    kind: categoryKind(category.name),
  };
}

function categoryData(input: CreateInput, businessType: string) {
  const chosen = ownerChoice(input.costBehavior);
  return {
    businessProfileId: input.businessProfileId,
    name: input.name,
    description: input.description,
    costBehavior: chosen ?? defaultCostBehavior(input.name, businessType),
    costBehaviorIsManual: chosen !== null,
  };
}

export async function createCategory(userId: number, input: CreateInput) {
  const profile = await requireOwnedBusinessProfile(userId, input.businessProfileId);
  const category = await prisma.expenseCategory.create({ data: categoryData(input, profile.type) });
  return toDTO(category, profile.type);
}

export async function acceptCategorySuggestion(
  userId: number,
  { businessProfileId, categoryKey }: { businessProfileId: number; categoryKey: string },
) {
  const entry = EXPENSE_TAXONOMY.find((item) => item.key === categoryKey && item.kind === "business");
  if (!entry) throw new ApiError(400, "Choose a standard business category.");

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
      data: categoryData({ businessProfileId, name: entry.name, description: categoryDescription(entry) }, profile.type),
    });
    return toDTO(category, profile.type);
  });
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

  const businessType = existing.businessProfile.type;
  const chosen = ownerChoice(input.costBehavior);
  // An explicit choice sticks; "let FinSight decide", or a rename of a category
  // FinSight classified, recomputes from the (new) name.
  const automatic = input.costBehavior !== undefined ? chosen === null : !existing.costBehaviorIsManual;
  const name = input.name ?? existing.name;
  const category = await prisma.expenseCategory.update({
    where: { id },
    data: {
      name: input.name,
      description: input.description,
      costBehavior: chosen ?? (automatic ? defaultCostBehavior(name, businessType) : undefined),
      costBehaviorIsManual: input.costBehavior !== undefined ? chosen !== null : undefined,
    },
  });
  return toDTO(category, businessType);
}
