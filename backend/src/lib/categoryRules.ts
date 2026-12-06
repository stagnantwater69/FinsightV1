import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { itemMatchKey, vendorMatchKey } from "./categoryHistory";

/**
 * The owner's standing instructions: "always file COKE 1.5L under Inventory",
 * "everything from Meralco is Utilities". Per D0-03 a rule the owner wrote is
 * the only High category source, so every categoriser asks these first.
 */
export const CATEGORY_RULE_KINDS = ["item", "vendor"] as const;
export type CategoryRuleKind = (typeof CATEGORY_RULE_KINDS)[number];

export interface LoadedCategoryRule {
  kind: string;
  matchKey: string;
  categoryId: number;
  categoryName: string;
}

/** The key a rule of this kind stores for the text the owner gave. */
export function ruleMatchKey(kind: CategoryRuleKind, text: string): string {
  return kind === "item" ? itemMatchKey(text) : vendorMatchKey(text);
}

/** Call only after authenticating ownership of the active business profile. */
export async function loadCategoryRules(
  businessProfileId: number,
  db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<LoadedCategoryRule[]> {
  const rows = await db.categoryRule.findMany({
    where: { businessProfileId, category: { businessProfileId } },
    select: { kind: true, matchKey: true, categoryId: true, category: { select: { name: true } } },
  });
  return rows.map((row) => ({ kind: row.kind, matchKey: row.matchKey, categoryId: row.categoryId, categoryName: row.category.name }));
}

/** The rule for this line: one about the item itself beats one about the shop. */
export function categoryFromRules(rules: LoadedCategoryRule[], description: string, vendor?: string | null) {
  const item = itemMatchKey(description);
  const shop = vendor ? vendorMatchKey(vendor) : "";
  const match = (item ? rules.find((rule) => rule.kind === "item" && rule.matchKey === item) : undefined)
    ?? (shop ? rules.find((rule) => rule.kind === "vendor" && rule.matchKey === shop) : undefined);
  return match ? { categoryId: match.categoryId, categoryName: match.categoryName } : null;
}
