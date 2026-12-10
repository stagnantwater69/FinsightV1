/**
 * Peso formatting — the single place an amount becomes a string.
 *
 * Identical output rules to web/src/components/Money.tsx so the same record
 * reads the same on both platforms. Display signs and precision use whole
 * centavos so floating-point residue cannot appear as a loss.
 */
export function roundMoneyToCentavos(value: number): number {
  const centavos = Math.round((Math.abs(value) + Number.EPSILON) * 100);
  if (!Number.isSafeInteger(centavos)) return value;
  if (centavos === 0) return 0;
  return (value < 0 ? -centavos : centavos) / 100;
}

export function formatMoney(
  value: number,
  { bare = false, signed = false }: { bare?: boolean; signed?: boolean } = {}
): string {
  const rounded = roundMoneyToCentavos(value);
  const abs = Math.abs(rounded).toLocaleString("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const sign = signed ? (rounded < 0 ? "−" : "+") : rounded < 0 ? "−" : "";
  return `${sign}${bare ? "" : "₱"}${abs}`;
}

// A plain decimal, optionally with correct thousands commas: "1250.5", "1,250.50", ".5", "-5". Not "1e3", "0x10" or "12,50".
const AMOUNT_SHAPE = /^-?(?=[\d.]*\d)(?:\d{1,3}(?:,\d{3})+|\d*)(?:\.\d*)?$/;

/**
 * What the owner typed in an amount box, as a number, or null when it is blank
 * or not a plain decimal. `Number()` alone read "1e3" as 1000 and "0x10" as 16,
 * and refused "1,250.50" as if it were zero.
 */
export function parseAmountInput(raw: string): number | null {
  const cleaned = raw.trim();
  return AMOUNT_SHAPE.test(cleaned) ? Number(cleaned.replace(/,/g, "")) : null;
}

/** Mirrors MAX_MONEY_AMOUNT in backend/src/lib/money.ts (a Decimal(12,2) column); keep the two in step. */
export const MAX_AMOUNT = 9_999_999_999.99;

/** The message a manual amount box shows before saving, or null when the amount is usable (above zero). */
export function amountInputError(raw: string): string | null {
  const value = parseAmountInput(raw);
  if (value === null && raw.trim() !== "") return "Enter the amount in numbers, like 1250.50.";
  if (value === null || !Number.isFinite(value) || value <= 0) return "Enter an amount greater than zero.";
  // Counted on the typed text so "1.10" passes and "1.000" does not; Number() would drop the zeros.
  const decimals = raw.trim().replace(/,/g, "").split(".")[1] ?? "";
  if (decimals.length > 2) return "Use up to 2 decimal places, like 1250.50.";
  if (value > MAX_AMOUNT) return "Enter an amount of 9,999,999,999.99 or less.";
  return null;
}

/** A scaled label for chart ticks and tight cells. Every plotted value also has an exact readout. */
export function compactAmount(value: number): string {
  const abs = Math.abs(value);
  const short = (divisor: number, unit: string) => `${formatMoney(value / divisor, { bare: true })}${unit}`;
  if (abs >= 999_995_000_000) return short(1_000_000_000_000, "T");
  if (abs >= 999_995_000) return short(1_000_000_000, "B");
  if (abs >= 999_995) return short(1_000_000, "M");
  if (abs >= 999.995) return short(1_000, "K");
  return formatMoney(value, { bare: true });
}

export function formatPercent(value: number, decimals = 1): string {
  return `${value.toFixed(decimals)}%`;
}

/** Maps a backend Notification.type onto the shared alert family. */
export type AlertKind = "duplicate" | "large-expense" | "needs-review" | "recurring" | "info";

export function alertKindFromType(type: string): AlertKind {
  const t = type.toLowerCase();
  if (t.includes("duplicate")) return "duplicate";
  if (t.includes("large")) return "large-expense";
  if (t.includes("review")) return "needs-review";
  // NOTIFICATION_TYPES.RECURRING_SCHEDULE — "Recurring Schedule". Kept in step
  // with web/src/components/Alert.tsx: a watched payment that is late or off
  // its expected amount is the whole reason the owner set up the schedule, so
  // it must not fall through to the informational treatment.
  if (t.includes("recurring")) return "recurring";
  return "info";
}
