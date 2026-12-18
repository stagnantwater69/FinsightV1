import { formatMoney } from "./money";
import type { LimitedFeature, PlanLimit } from "./types";

/**
 * A metered action refused by the plan comes back as 402 PLAN_LIMIT_REACHED.
 * api.ts announces it here once, and UpgradePrompt (mounted beside the tabs)
 * explains it, so no screen needs its own handling; the screen's own error
 * line still shows the server's sentence. Same as web/src/lib/planLimit.ts.
 */
export function planLimitFromBody(status: number, body: unknown): PlanLimit | null {
  if (status !== 402 || !body || typeof body !== "object") return null;
  const data = body as { code?: string; limit?: PlanLimit };
  return data.code === "PLAN_LIMIT_REACHED" && data.limit ? data.limit : null;
}

type Listener = (limit: PlanLimit) => void;
const listeners = new Set<Listener>();

export function onPlanLimit(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function announcePlanLimit(limit: PlanLimit): void {
  for (const listener of listeners) listener(limit);
}

export const FEATURE_LABEL: Record<LimitedFeature, string> = {
  RECEIPT_SCAN: "Receipt scans",
  AI_CREDIT: "AI credits",
  CSV_IMPORT: "CSV imports",
  BUSINESS_PROFILES: "Business profiles",
};

export const PLAN_FEATURES: LimitedFeature[] = ["RECEIPT_SCAN", "AI_CREDIT", "CSV_IMPORT", "BUSINESS_PROFILES"];

/** One sentence on what a unit is, where it is not obvious. */
export const FEATURE_NOTE: Partial<Record<LimitedFeature, string>> = {
  AI_CREDIT: "Basic answers from your records and rule-based category suggestions are free. Each AI answer, regeneration, purchase review or AI category suggestion uses one credit.",
  CSV_IMPORT: "One import is one file you confirm. Undoing an import doesn't give it back.",
  BUSINESS_PROFILES: "Archived businesses count too.",
};

/** "January 1", in Manila time, where the monthly allowance resets. */
export function resetDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", month: "long", day: "numeric" });
}

export function pesos(centavos: number): string {
  return formatMoney(centavos / 100);
}

export const PLAN_INCLUSIONS = "Both plans include manual records, financial tracking, analytics and basic Ask FinSight answers.";
export const PLAN_CYCLE = "Monthly limits are shared across your businesses and reset on the 1st at midnight, Manila time.";

export function usageWarning(used: number, limit: number): string | null {
  if (used >= limit) return "Limit reached";
  return used * 5 >= limit * 4 ? "Almost at limit" : null;
}

const DAY_MS = 86_400_000;

/** "first" from 7 days before Pro ends, "last" from 1 day before; null otherwise. Same rule as web. */
export function reminderStage(endsAt: string | null, now: number = Date.now()): "first" | "last" | null {
  if (!endsAt) return null;
  const left = new Date(endsAt).getTime() - now;
  if (left <= 0) return null;
  if (left <= DAY_MS) return "last";
  return left <= 7 * DAY_MS ? "first" : null;
}
