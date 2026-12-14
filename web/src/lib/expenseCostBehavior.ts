import type { ExpenseCostBehavior } from "./types";

/**
 * Two cost types, in the owner's words: FinSight sets one for every category.
 * The server no longer returns MIXED or UNCLASSIFIED; the labels below only
 * cover a category loaded before the conversion ran.
 */
export const COST_BEHAVIOR_LABEL: Record<ExpenseCostBehavior, string> = {
  FIXED: "Same every month",
  VARIABLE: "Goes up when you sell more",
  MIXED: "Being set by FinSight",
  UNCLASSIFIED: "Being set by FinSight",
};

export const COST_BEHAVIOR_OPTIONS = (["FIXED", "VARIABLE"] as const).map((value) => ({ value, label: COST_BEHAVIOR_LABEL[value] }));

export function isExpenseCostBehavior(value: string | null): value is "FIXED" | "VARIABLE" {
  return value === "FIXED" || value === "VARIABLE";
}
