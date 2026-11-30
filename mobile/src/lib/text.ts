/** "1 day", "3 days", "1 category", "2 categories". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Up to two initials for an avatar with no picture. Pass the name parts
 * (first, last), or one name to be split on spaces: "Lomi Republic" → "LR".
 */
export function initials(...parts: string[]): string {
  const words = parts.length === 1 ? (parts[0] ?? "").trim().split(/\s+/) : parts.map((part) => part.trim());
  return words.filter(Boolean).slice(0, 2).map((word) => word.charAt(0)).join("").toUpperCase() || "?";
}
