import { taxonomyKeyForName, type TaxonomyKey } from "./expenseTaxonomy";
import { businessUseOf } from "./itemCategoriser";

/** UNCLASSIFIED is displayed as Undetermined. MIXED is a legacy value. */
export type CostType = "FIXED" | "VARIABLE" | "UNCLASSIFIED";

export function needsCategory(name: string | undefined) {
  return !name?.trim() || /^uncategori[sz]ed$/i.test(name.trim());
}

const FIXED_KEYS: ReadonlySet<TaxonomyKey> = new Set<TaxonomyKey>([
  "equipment", "office_equipment", "furniture", "electronics", "tools", "repairs", "office_supplies",
  "printing_supplies", "rent", "water", "telecom", "advertising", "software", "professional_services",
  "licenses", "insurance", "salaries", "employee_benefits", "training", "office_admin", "interest",
  "other_financial", "personal_bills",
]);

/**
 * FinSight's cost type for a category: "same every month" (FIXED) or "goes up
 * when you sell more" (VARIABLE). Owners are not accountants, so FinSight sets
 * a default and leaves ambiguous categories undetermined. Bills that are partly
 * both go to their bigger part: electricity follows how long the shop runs,
 * water is an input only where the work uses it.
 */
export function defaultCostBehavior(categoryName: string, businessType: string | null | undefined): CostType {
  const name = categoryName.toLowerCase();
  const key = taxonomyKeyForName(categoryName);
  const { context, specialty } = businessUseOf(businessType);
  const usesWater = context === "food" || context === "agriculture"
    || specialty === "laundry" || specialty === "car_wash" || specialty === "water_refilling";

  if (key === "telecom" || /\b(load|internet|phone|postpaid|prepaid)\b/.test(name)) {
    return /\b(load|prepaid|top ?up)\b/.test(name) ? "VARIABLE" : "FIXED";
  }
  if ((key === "salaries" || /\b(?:salaries|salary|wages)\b/.test(name)) && /\b(piece|per (job|order|head)|pakyaw|arawan|commission)/.test(name)) return "VARIABLE";
  if (key === "water") return usesWater ? "VARIABLE" : "FIXED";
  if (key === "repairs" && (specialty === "laundry" || specialty === "car_wash")) return "VARIABLE";
  if (key === "printing_supplies" && specialty === "printing") return "VARIABLE";
  if (!key || key === "other_operating") return "UNCLASSIFIED";
  return FIXED_KEYS.has(key) ? "FIXED" : "VARIABLE";
}

/** Older unclassified categories had no explicit owner choice. */
export function effectiveCostType(
  stored: string, categoryName: string, businessType: string | null | undefined, manual = false,
): CostType {
  if (stored === "UNCLASSIFIED" && manual) return stored;
  return stored === "FIXED" || stored === "VARIABLE" ? stored : defaultCostBehavior(categoryName, businessType);
}
