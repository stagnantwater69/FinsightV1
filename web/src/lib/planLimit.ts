import { isAxiosError } from "axios";
import type { LimitedFeature, PlanLimit } from "./types";

/**
 * A metered action refused by the plan comes back as 402 PLAN_LIMIT_REACHED.
 * The API interceptor announces it here once, and UpgradePrompt (mounted in
 * the app shell) explains it, so no screen needs its own handling; the
 * screen's own error line still shows the server's sentence.
 */
export function planLimitOf(err: unknown): PlanLimit | null {
  if (!isAxiosError(err) || err.response?.status !== 402) return null;
  const data = err.response.data as { code?: string; limit?: PlanLimit } | undefined;
  return data?.code === "PLAN_LIMIT_REACHED" && data.limit ? data.limit : null;
}

type Listener = (limit: PlanLimit) => void;
const listeners = new Set<Listener>();

export function onPlanLimit(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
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
  AI_CREDIT: "One credit is one Ask FinSight question, a regenerated answer, a purchase review or an AI category pick.",
  CSV_IMPORT: "One import is one file you confirm. Undoing an import doesn't give it back.",
  BUSINESS_PROFILES: "Archived businesses count too.",
};

/** "January 1", in Manila time, where the monthly allowance resets. */
export function resetDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", month: "long", day: "numeric" });
}

export function pesos(centavos: number): string {
  return `₱${(centavos / 100).toLocaleString("en-PH", { maximumFractionDigits: 2 })}`;
}

const DAY_MS = 86_400_000;

/** "first" from 7 days before Plus ends, "last" from 1 day before; null otherwise. Same rule on Android. */
export function reminderStage(endsAt: string | null, now: number = Date.now()): "first" | "last" | null {
  if (!endsAt) return null;
  const left = new Date(endsAt).getTime() - now;
  if (left <= 0) return null;
  if (left <= DAY_MS) return "last";
  return left <= 7 * DAY_MS ? "first" : null;
}
