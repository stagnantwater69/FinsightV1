import type { SupportCategory } from "./types";

/** Same labels as web/src/lib/support.ts. */
export const SUPPORT_CATEGORY_LABEL: Record<SupportCategory, string> = {
  ACCOUNT: "Signing in or my account",
  PAYMENT: "Paying for Plus",
  RECEIPT_SCAN: "Scanning receipts",
  OTHER: "Something else",
};

export const SUPPORT_MAX_LENGTH = 4000;

export function formatSupportTime(iso: string) {
  return new Date(iso).toLocaleString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
