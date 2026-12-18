import type { ExpenseCostBehavior } from "./types";

export const COST_BEHAVIOR_LABEL: Record<ExpenseCostBehavior, string> = {
  FIXED: "Fixed",
  VARIABLE: "Variable",
  MIXED: "Being set by FinSight",
  UNCLASSIFIED: "Undetermined",
};

export type SavedExpenseCost = { costBehaviorSnapshot?: "FIXED" | "VARIABLE" | "UNCLASSIFIED" | null };

export function needsCategory(name?: string | null) {
  return !name?.trim() || /^uncategori[sz]ed$/i.test(name.trim());
}

export const COST_BEHAVIOR_OPTIONS = (["FIXED", "VARIABLE", "UNCLASSIFIED"] as const).map((value) => ({ value, label: COST_BEHAVIOR_LABEL[value] }));

export function isExpenseCostBehavior(value: string | null): value is "FIXED" | "VARIABLE" | "UNCLASSIFIED" {
  return value === "FIXED" || value === "VARIABLE" || value === "UNCLASSIFIED";
}
