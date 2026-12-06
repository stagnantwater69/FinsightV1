import { prisma } from "../config/prisma";

export interface ConfirmedCategoryChoice {
  description: string;
  vendor: string | null;
  categoryId: number;
  categoryName: string;
}

const normalise = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
const isUncategorised = (name: string) => /^uncategori[sz]ed$/i.test(name.trim());

/** Call only after authenticating ownership of the active business profile. */
export async function loadConfirmedCategoryHistory(businessProfileId: number): Promise<ConfirmedCategoryChoice[]> {
  const records = await prisma.expenseRecord.findMany({
    where: {
      businessProfileId,
      category: { businessProfileId },
      OR: [{ receiptScanId: null }, { receiptScan: { confirmationStatus: "Confirmed" } }],
    },
    select: { description: true, vendor: true, categoryId: true, category: { select: { name: true } } },
    orderBy: { id: "desc" },
    take: 200,
  });
  return records.filter((record) => !isUncategorised(record.category.name)).map((record) => ({
    description: record.description,
    vendor: record.vendor,
    categoryId: record.categoryId,
    categoryName: record.category.name,
  }));
}

const UNITS: [RegExp, string][] = [
  [/^(l|lt|ltr|ltrs|liter|liters|litre|litres)$/, "l"],
  [/^(ml|mls)$/, "ml"],
  [/^(kg|kgs|kilo|kilos)$/, "kg"],
  [/^(g|gm|gms|gr|grm|grms|gram|grams)$/, "g"],
  [/^(pc|pcs|piece|pieces)$/, "pc"],
];
const unitOf = (word: string) => UNITS.find(([pattern]) => pattern.test(word))?.[1] ?? null;

/**
 * A description's words with sizes written one way: "COKE 1.5L", "Coke 1.5 LTR"
 * and "coke 1.50-liter" are all "coke 1.5l". Numbers survive as written,
 * apart from a decimal's trailing zeros, so 1L and 1.5L, or 001 and 1, stay
 * apart.
 */
function descriptionWords(value: string): string[] {
  const words: string[] = [];
  for (const token of value.toLowerCase().match(/\d*\.\d+|\d+|[a-z]+/g) ?? []) {
    const unit = unitOf(token);
    const previous = words[words.length - 1];
    if (unit && previous && /^[\d.]+$/.test(previous)) words[words.length - 1] = previous + unit;
    else if (token.includes(".")) words.push(`${token.startsWith(".") ? "0" : ""}${token}`.replace(/\.?0+$/, ""));
    else words.push(token);
  }
  return words;
}

/** The key an item is matched on, here and by owner rules (lib/categoryRules). */
export const itemMatchKey = (description: string) => descriptionWords(description).join(" ");
/** The key a shop is matched on. */
export const vendorMatchKey = normalise;

/**
 * Exact wording, preserving quantities and product digits; no fuzzy guesses.
 * The same shop's choice wins. Otherwise the latest choice, unless shops
 * disagree: "Rice" filed as stock at one and as meals at another says
 * nothing about a third, or about an unnamed one. One shop's changing answer
 * is the owner changing their mind, and the latest stands.
 */
export function categoryFromHistory(history: ConfirmedCategoryChoice[], description: string, vendor?: string | null) {
  const descriptionKey = itemMatchKey(description);
  if (!descriptionKey) return null;
  const matches = history.filter((choice) => itemMatchKey(choice.description) === descriptionKey);
  const vendorKey = vendor ? normalise(vendor) : null;
  const sameVendor = vendorKey ? matches.find((choice) => choice.vendor && normalise(choice.vendor) === vendorKey) : undefined;
  const [latest] = matches;
  const shopsDisagree = new Set(matches.map((choice) => normalise(choice.vendor ?? ""))).size > 1
    && matches.some((choice) => choice.categoryId !== latest?.categoryId);
  const match = sameVendor ?? (shopsDisagree ? undefined : latest);
  return match ? { categoryId: match.categoryId, categoryName: match.categoryName, source: "history" as const } : null;
}

/** The name without its sizes and pack counts: "SAFEGUARD BAR WHITE 60G" and "... 135 GRAMS" share one. */
const withoutSizes = (value: string) =>
  descriptionWords(value).filter((word) => !/\d/.test(word) && !unitOf(word)).join(" ");

/**
 * The category the owner has filed this product under in other sizes. Only
 * when at least two confirmed rows share the name and every one of them agrees;
 * a guess from one row, or from rows that disagree, is not offered.
 */
export function categoryFromSimilarHistory(history: ConfirmedCategoryChoice[], description: string) {
  const key = withoutSizes(description);
  if (key.length < 4) return null;
  const matches = history.filter((choice) => withoutSizes(choice.description) === key);
  const [first] = matches;
  if (!first || matches.length < 2 || matches.some((choice) => choice.categoryId !== first.categoryId)) return null;
  return { categoryId: first.categoryId, categoryName: first.categoryName, source: "history" as const };
}

export interface CategoryAlternative {
  categoryId: number;
  categoryName: string;
  /** Owner-facing: why this is worth a look. */
  reason: string;
}

/**
 * The next-best categories behind the one already picked, best first, at most
 * two, so the owner sees three choices. Each has evidence about this item:
 * filed there before, the same product filed there consistently in other
 * sizes, or what the categoriser read in its words. A shop's usual category
 * is not offered: it says nothing about this item. Never ranks above the pick.
 */
export function categoryAlternatives(
  history: ConfirmedCategoryChoice[],
  description: string,
  options: {
    pickedId: number | null;
    assignableIds: Set<number>;
    /** The categoriser's reading, when it maps to one of the business's categories. */
    categoriser?: { categoryId: number; categoryName: string; reason: string } | null;
  },
): CategoryAlternative[] {
  const out: CategoryAlternative[] = [];
  const offer = (categoryId: number, categoryName: string, reason: string) => {
    if (out.length >= 2 || categoryId === options.pickedId || !options.assignableIds.has(categoryId)) return;
    if (out.some((alternative) => alternative.categoryId === categoryId)) return;
    out.push({ categoryId, categoryName, reason });
  };

  const itemKey = itemMatchKey(description);
  if (itemKey) {
    for (const choice of history) {
      if (itemMatchKey(choice.description) === itemKey) offer(choice.categoryId, choice.categoryName, "You filed this item here before.");
    }
  }
  const sized = categoryFromSimilarHistory(history, description);
  if (sized) offer(sized.categoryId, sized.categoryName, "You filed this item here in other sizes.");
  if (options.categoriser) offer(options.categoriser.categoryId, options.categoriser.categoryName, options.categoriser.reason);
  return out;
}
