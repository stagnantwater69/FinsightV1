import type { PlanCode, UsageFeature } from "@prisma/client";
import { env } from "./env";

/*
 * Every plan number in one place. Each value can be overridden from the environment (see
 * .env.example), and nothing else in the codebase may hard-code one.
 */
export const PLANS_PROVISIONAL = false;

/** Monthly allowances reset at 00:00 on the 1st in this timezone. */
export const USAGE_CYCLE_TIMEZONE = "Asia/Manila";

export const PLUS_PRICE_CENTAVOS = env.PLUS_PRICE_PESOS * 100;
export const PLUS_PERIOD_DAYS = env.PLUS_PERIOD_DAYS;

// Frozen terms of the original paid offer, identified by the price saved with each payment.
export const LEGACY_PLUS = { priceCentavos: 9900, RECEIPT_SCAN: 150, AI_CREDIT: 100 } as const;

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

/** Proof images are removed this long after the payment was decided. */
export const PAYMENT_PROOF_RETENTION_DAYS = 365;
/** How long an admin's link to a proof image stays valid. */
export const PAYMENT_PROOF_URL_TTL_SECONDS = 5 * 60;
export const PAYMENT_PROOF_MAX_BYTES = 5 * 1024 * 1024;
/** A QR code image is a few kilobytes; this leaves room for a phone screenshot of one. */
export const PAYMENT_QR_MAX_BYTES = 300 * 1024;
/** Days before Pro ends that the owner's reminder banner appears, and turns urgent. */
export const PLUS_REMINDER_DAYS = { first: 7, last: 1 } as const;

/**
 * Rough provider cost per unit used, low and high, in centavos (measured 2026-12-09).
 * Estimates for the Usage page only, never invoices: not every scan reaches Gemini,
 * and an AI credit can be a category pick as well as a question.
 */
export const ESTIMATED_COST_CENTAVOS: Partial<Record<UsageFeature, { low: number; high: number }>> = {
  RECEIPT_SCAN: { low: 13, high: 13 },
  AI_CREDIT: { low: 50, high: 100 },
};

export type PaymentAccount = { name: string; number: string } | null;

/** The collection accounts, or null for a channel without both a name and a number. */
export function paymentAccounts(): { GOTYME: PaymentAccount; MAYA: PaymentAccount } {
  const account = (name: string, number: string): PaymentAccount => (name && number ? { name, number } : null);
  return {
    GOTYME: account(env.PAYMENT_GOTYME_NAME, env.PAYMENT_GOTYME_NUMBER),
    MAYA: account(env.PAYMENT_MAYA_NAME, env.PAYMENT_MAYA_NUMBER),
  };
}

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
