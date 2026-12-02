export function roundMoneyToCentavos(value: number): number {
  const centavos = Math.round((Math.abs(value) + Number.EPSILON) * 100);
  if (!Number.isSafeInteger(centavos)) return value;
  if (centavos === 0) return 0;
  return (value < 0 ? -centavos : centavos) / 100;
}

/** A whole percent that never rounds a shortfall up to, or an overshoot down to, exactly 100. */
export function progressPercentText(percent: number): string {
  const whole = Math.round(percent);
  if (whole === 100 && percent !== 100) return percent < 100 ? "<100" : ">100";
  return String(whole === 0 ? 0 : whole);
}
