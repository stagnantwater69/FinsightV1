export function roundMoneyToCentavos(value: number): number {
  const centavos = Math.round((Math.abs(value) + Number.EPSILON) * 100);
  if (!Number.isSafeInteger(centavos)) return value;
  if (centavos === 0) return 0;
  return (value < 0 ? -centavos : centavos) / 100;
}

const pesoUnits = new Intl.NumberFormat("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const wholePesos = new Intl.NumberFormat("en-PH", { maximumFractionDigits: 0 });

export function formatMoney(value: number, { decimals = true, bare = false, signed = false } = {}): string {
  const rounded = roundMoneyToCentavos(value);
  const subPeso = Math.abs(rounded) > 0 && Math.abs(rounded) < 0.5;
  const amount = (decimals || subPeso ? pesoUnits : wholePesos).format(Math.abs(rounded));
  const sign = rounded < 0 ? "−" : signed ? "+" : "";
  return `${sign}${bare ? "" : "₱"}${amount}`;
}

export function formatMoneyInput(value: string | number): string | number {
  if (value === "") return value;
  const amount = Number(value);
  const rounded = roundMoneyToCentavos(amount);
  return Number.isFinite(amount) && amount === rounded ? rounded.toFixed(2) : value;
}

/** A whole percent that never rounds a shortfall up to, or an overshoot down to, exactly 100. */
export function progressPercentText(percent: number): string {
  const whole = Math.round(percent);
  if (whole === 100 && percent !== 100) return percent < 100 ? "<100" : ">100";
  return String(whole === 0 ? 0 : whole);
}
