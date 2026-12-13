import { prisma } from "../config/prisma";
import { requireOwnedBusinessProfile } from "../lib/ownership";
import { ruleMatchKey, type CategoryRuleKind } from "../lib/categoryRules";
import { ApiError } from "../middleware/error.middleware";

export interface CategoryRuleInput {
  kind: CategoryRuleKind;
  /** The item name or shop name as the owner saw it. */
  text: string;
  vendor?: string;
  categoryId: number;
}

const ruleSelect = {
  id: true,
  kind: true,
  label: true,
  categoryId: true,
  createdAt: true,
  category: { select: { name: true } },
} as const;

type RuleRow = { id: number; kind: string; label: string; categoryId: number; createdAt: Date; category: { name: string } };

function toDTO(rule: RuleRow) {
  return { id: rule.id, kind: rule.kind, label: rule.label, categoryId: rule.categoryId, categoryName: rule.category.name, createdAt: rule.createdAt };
}

export async function listCategoryRules(userId: number, businessProfileId: number) {
  await requireOwnedBusinessProfile(userId, businessProfileId);
  const rules = await prisma.categoryRule.findMany({
    where: { businessProfileId },
    select: ruleSelect,
    orderBy: { id: "desc" },
  });
  return rules.map(toDTO);
}

function labelForRule(input: CategoryRuleInput): string {
  const text = input.text.trim();
  if (input.kind !== "itemVendor") return text;

  const label = Array.from(`${text} from ${input.vendor?.trim() ?? ""}`);
  return label.length > 255 ? `${label.slice(0, 254).join("")}…` : label.join("");
}

/**
 * Saves the owner's rules. One per item or shop: saving another category for
 * the same one replaces the old rule rather than adding a rival to it.
 */
export async function saveCategoryRules(userId: number, businessProfileId: number, inputs: CategoryRuleInput[]) {
  await requireOwnedBusinessProfile(userId, businessProfileId);
  const categoryIds = [...new Set(inputs.map((input) => input.categoryId))];
  const owned = await prisma.expenseCategory.count({ where: { id: { in: categoryIds }, businessProfileId } });
  if (owned !== categoryIds.length) throw new ApiError(404, "Category not found");

  const prepared = inputs.map((input) => ({
    ...input,
    label: labelForRule(input),
    matchKey: ruleMatchKey(input.kind, input.text, input.vendor),
  }));
  if (prepared.some((rule) => !rule.matchKey)) throw new ApiError(400, "A rule needs an item or shop name with letters or numbers");
  // Normalising spaces out "a1a1" as "a 1 a 1", so the key can outgrow the text.
  if (prepared.some((rule) => rule.matchKey.length > 255)) throw new ApiError(400, "That name is too long for a rule");

  const saved = await prisma.$transaction(prepared.map((rule) => prisma.categoryRule.upsert({
    where: { businessProfileId_kind_matchKey: { businessProfileId, kind: rule.kind, matchKey: rule.matchKey } },
    create: { businessProfileId, kind: rule.kind, matchKey: rule.matchKey, label: rule.label, categoryId: rule.categoryId },
    update: { label: rule.label, categoryId: rule.categoryId },
    select: ruleSelect,
  })));
  return saved.map(toDTO);
}

export async function deleteCategoryRule(userId: number, businessProfileId: number, ruleId: number) {
  await requireOwnedBusinessProfile(userId, businessProfileId);
  const { count } = await prisma.categoryRule.deleteMany({ where: { id: ruleId, businessProfileId } });
  // Someone else's rule and no rule at all look the same from outside.
  if (count === 0) throw new ApiError(404, "Rule not found");
}
