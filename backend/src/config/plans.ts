import type { PlanCode, UsageFeature } from "@prisma/client";
import { env } from "./env";

/*
 * Every plan number in one place. Values are provisional until the price and
 * allowances are decided; each can be overridden from the environment (see
 * .env.example), and nothing else in the codebase may hard-code one.
 */
export const PLANS_PROVISIONAL = true;

/** Monthly allowances reset at 00:00 on the 1st in this timezone. */
export const USAGE_CYCLE_TIMEZONE = "Asia/Manila";

export const PLUS_PRICE_CENTAVOS = env.PLUS_PRICE_PESOS * 100;
export const PLUS_PERIOD_DAYS = env.PLUS_PERIOD_DAYS;

export type MeteredFeature = UsageFeature;

export const MONTHLY_LIMITS: Record<PlanCode, Record<UsageFeature, number>> = {
  FREE: {
    RECEIPT_SCAN: env.PLAN_FREE_RECEIPT_SCANS,
    AI_CREDIT: env.PLAN_FREE_AI_CREDITS,
    CSV_IMPORT: env.PLAN_FREE_CSV_IMPORTS,
  },
  PLUS: {
    RECEIPT_SCAN: env.PLAN_PLUS_RECEIPT_SCANS,
    AI_CREDIT: env.PLAN_PLUS_AI_CREDITS,
    CSV_IMPORT: env.PLAN_PLUS_CSV_IMPORTS,
  },
};

/** A total, not monthly; archived profiles count. */
export const BUSINESS_PROFILE_LIMITS: Record<PlanCode, number> = {
  FREE: env.PLAN_FREE_BUSINESS_PROFILES,
  PLUS: env.PLAN_PLUS_BUSINESS_PROFILES,
};

/** What GET /subscription and the admin Plans page show. */
export function planCatalogue() {
  return {
    provisional: PLANS_PROVISIONAL,
    cycleTimezone: USAGE_CYCLE_TIMEZONE,
    plus: { priceCentavos: PLUS_PRICE_CENTAVOS, periodDays: PLUS_PERIOD_DAYS },
    limits: {
      FREE: { ...MONTHLY_LIMITS.FREE, BUSINESS_PROFILES: BUSINESS_PROFILE_LIMITS.FREE },
      PLUS: { ...MONTHLY_LIMITS.PLUS, BUSINESS_PROFILES: BUSINESS_PROFILE_LIMITS.PLUS },
    },
  };
}
