import { prisma } from "../config/prisma";
import { categoryKind } from "./expenseTaxonomy";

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

// Model numbers and strengths distinguish products. Only strip normalized package quantities.
const withoutSizes = (value: string) =>
  descriptionWords(value).filter((word) => !/^\d+(?:\.\d+)?(?:l|ml|kg|g|pc)$/.test(word)).join(" ");

export function categoryFromSimilarHistory(history: ConfirmedCategoryChoice[], description: string, vendor?: string | null) {
  const key = withoutSizes(description);
  if (key.length < 4 || !/[a-z]/.test(key)) return null;
  const matches = history.filter((choice) => withoutSizes(choice.description) === key);
  const [first] = matches;
  if (!first || matches.length < 2) return null;
  if (matches.every((choice) => choice.categoryId === first.categoryId)) {
    return { categoryId: first.categoryId, categoryName: first.categoryName, source: "history" as const };
  }

  // History is newest first. Apply the same three-purchase test as manual entry, only at this shop.
  const shop = vendorMatchKey(vendor ?? "");
  if (!shop) return null;
  const recent = matches.filter((choice) => vendorMatchKey(choice.vendor ?? "") === shop).slice(0, 3);
  const [latest] = recent;
  if (!latest || recent.length < 3 || recent.some((choice) => choice.categoryId !== latest.categoryId)) return null;
  return { categoryId: latest.categoryId, categoryName: latest.categoryName, source: "history" as const };
}

const variants = [
  {
    products: /^(?:syrup|juice|tea|powder|soda|yogu?rt|ice cream|wafer|cookies?|crackers?|chips|drink|milk|candy|jam|puree)$/,
    options: /^(?:mango|melon|peach|strawberry|blueberry|raspberry|grape|orange|lemon|apple|pineapple|lychee|watermelon|calamansi|banana|vanilla|chocolate|caramel|hazelnut|mocha|ube|pandan|matcha|taro|cheese|barbecue|chili|original)$/,
  },
  {
    products: /^(?:soap|shampoo|conditioner|detergent|cleaner|softener|hand wash|dishwashing liquid)$/,
    options: /^(?:lavender|floral|rose|citrus|lemon|apple|jasmine|mint|unscented|original)$/,
  },
  {
    products: /^(?:ink|toner|marker|pen|paint|vinyl|thread|yarn|ribbon|fabric|shirt)$/,
    options: /^(?:cyan|magenta|yellow|black|white|red|blue|green|pink|orange|purple|brown|silver|gray|grey)$/,
  },
];
const genericBrand = /^(?:assorted|bulk|business|classic|common|daily|discount|extra|family|food|fresh|fruit|generic|home|house|imported|local|mixed|natural|office|organic|original|other|personal|plain|premium|regular|retail|sale|shop|special|staff|stock|store|supply|wholesale)$/;

// Only a named variant may change. Extra words can indicate another product, strength or purpose.
function productVariant(description: string) {
  const [brand, ...parts] = withoutSizes(description).split(" ");
  if (!brand || !/^[a-z]{4,}$/.test(brand) || genericBrand.test(brand) || parts.length < 2 || parts.length > 3) return null;
  if (variants.some(({ products, options }) => products.test(brand) || options.test(brand))) return null;
  for (const { products, options } of variants) {
    const index = parts.findIndex((word) => options.test(word));
    if (index < 0) continue;
    const product = parts.filter((_, i) => i !== index).join(" ");
    if (products.test(product)) return { family: brand + " " + product, variant: parts[index]! };
  }
  return null;
}

export function categoryFromRecurringHistory(history: ConfirmedCategoryChoice[], description: string, vendor?: string | null) {
  const shop = vendorMatchKey(vendor ?? "");
  if (history.length < 3 || !shop || /^(?:unknown|none|n\/a|unspecified|no vendor)$/.test(shop)) return null;
  const target = productVariant(description);
  if (!target) return null;
  const seen = new Set<string>();
  let first: ConfirmedCategoryChoice | undefined;
  let count = 0;
  for (const choice of history) {
    if (vendorMatchKey(choice.vendor ?? "") !== shop || isUncategorised(choice.categoryName)) continue;
    const other = productVariant(choice.description);
    if (other?.family !== target.family && withoutSizes(choice.description) !== target.family) continue;
    first ??= choice;
    if (first.categoryId !== choice.categoryId || other?.variant === target.variant) return null;
    if (other) {
      seen.add(other.variant);
      count++;
    }
  }
  if (!first || count < 3 || seen.size < 2) return null;
  return { categoryId: first.categoryId, categoryName: first.categoryName, source: "history" as const, confidence: "low" as const };
}

// Each group describes one purchase. Sharing a category, merchant or a word such as "bill" is insufficient.
const equivalentPurchases = [
  ["electric bill", "electricity bill", "power bill", "bayad sa kuryente", "bayad sa kurente", "bayad sa koryente", "bill ng kuryente", "bill sa kuryente"],
  ["water bill", "water utility bill", "bayad sa tubig", "bill ng tubig", "bill sa tubig"],
  ["internet bill", "internet subscription", "bayad sa internet", "bill sa internet", "bill ng internet"],
  ["mobile load", "prepaid load", "cellphone load", "load sa cellphone"],
  ["stall rent", "stall rental", "upa sa pwesto", "upa sa puwesto", "renta sa pwesto", "abang sa pwesto"],
  ["shop rent", "store rent", "upa sa tindahan", "abang sa tindahan", "renta sa tindahan"],
  ["delivery fee", "delivery charge", "bayad sa delivery", "bayad sa paghatid", "bayad sa pag deliver"],
  ["bank transfer fee", "bank transfer charge", "bank transfer service fee"],
  ["staff wages", "staff salaries", "employee wages", "sahod ng empleyado", "sweldo ng staff", "suweldo ng staff"],
  ["staff lunch", "lunch for staff", "tanghalian ng staff", "paniudto sa staff", "tanghalian para sa mga empleyado"],
  ["aircon cleaning", "air conditioner cleaning", "linis ng aircon", "pa cleaning ng aircon"],
  ["lpg refill", "refill ng lpg", "refill sa lpg", "lpg recharge"],
];
const equivalentProducts = [
  ["fresh milk", "sariwang gatas", "preskong gatas"],
  ["powdered milk", "milk powder", "gatas na pulbos"],
  ["coconut milk", "gata ng niyog", "gata sa lubi"],
  ["brown sugar", "asukal na pula", "pulang asukal", "brown nga asukal"],
  ["white sugar", "puting asukal", "asukal na puti", "puti nga asukal"],
  ["all purpose flour", "allpurpose flour", "ap flour", "all purpose harina"],
  ["cooking oil", "mantika pangluto", "mantikang pangluto", "mantika sa pagluto"],
  ["ground coffee", "ground coffee beans", "giniling na kape"],
  ["chicken eggs", "itlog ng manok", "itlog sa manok"],
  ["dishwashing liquid", "dish washing liquid", "dishwash liquid", "liquid dish soap", "likidong panghugas ng pinggan"],
  ["laundry powder", "laundry detergent powder", "powdered laundry detergent", "sabon panlaba powder"],
  ["fabric conditioner", "fabric softener", "fabcon"],
  ["trash bags", "garbage bags", "supot ng basura", "supot para sa basura"],
  ["packing tape", "packaging tape", "carton sealing tape"],
  ["thermal receipt paper", "thermal receipt roll", "thermal paper roll", "thermal receipt rolls"],
  ["sewing thread", "sinulid pangtahi", "sinulid sa pagtahi"],
];
const purchaseAliases = new Map(equivalentPurchases.flatMap((group) => group.map((phrase) => [phrase, group] as const)));
const productAliases = new Map(equivalentProducts.flatMap((group) => group.map((phrase) => [phrase, group] as const)));

function semanticPurchase(description: string) {
  const phrase = withoutSizes(description);
  const service = purchaseAliases.get(phrase);
  if (service) return itemMatchKey(description) === phrase ? { group: service, brand: "", phrase } : null;
  const product = productAliases.get(phrase);
  if (product) return { group: product, brand: "", phrase };
  const split = phrase.indexOf(" ");
  if (split < 4) return null;
  const brand = phrase.slice(0, split);
  if (!/^[a-z]+$/.test(brand) || genericBrand.test(brand)
    || /^(?:family|pamilya|sarili|sariling|bahay|balay|pangbahay|resale|paninda|employee|customer|household|hindi|dili|never)$/.test(brand)) return null;
  const group = productAliases.get(phrase.slice(split + 1));
  return group ? { group, brand, phrase } : null;
}

export function categoryFromSemanticHistory(history: ConfirmedCategoryChoice[], description: string, vendor?: string | null) {
  const shop = vendorMatchKey(vendor ?? "");
  if (history.length < 3 || !shop || /^(?:unknown|none|n\/a|unspecified|no vendor)$/.test(shop)) return null;
  const target = semanticPurchase(description);
  if (!target) return null;
  let first: ConfirmedCategoryChoice | undefined;
  let confirmations = 0;
  let translated = false;
  for (const choice of history) {
    if (vendorMatchKey(choice.vendor ?? "") !== shop || isUncategorised(choice.categoryName)) continue;
    const earlier = semanticPurchase(choice.description);
    if (!earlier || earlier.group !== target.group || earlier.brand !== target.brand) continue;
    first ??= choice;
    if (first.categoryId !== choice.categoryId || categoryKind(choice.categoryName) === "personal") return null;
    if (earlier.phrase !== target.phrase) translated = true;
    confirmations++;
  }
  if (!first || confirmations < 3 || !translated) return null;
  return { categoryId: first.categoryId, categoryName: first.categoryName, source: "history" as const, confidence: "low" as const };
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
