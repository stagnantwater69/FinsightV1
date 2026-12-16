import { categoryKind, taxonomyKeyForName, type TaxonomyKey } from "./expenseTaxonomy";
import { withoutNegatedPurposes } from "./itemCategoriser";

type Treatment = "operating" | "excluded" | "bulk" | "review";

const stock = new Set<TaxonomyKey>([
  "inventory", "raw_materials", "packaging_materials", "store_supplies", "cleaning_supplies",
  "office_supplies", "printing_supplies",
]);
const multipleMonths = /\b(?:multi month|(?:this|next) quarter|(?:[2-9]|\d{2,}|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|several) months?)\b/;
const resale = /\b(?:for resale|for reselling|to resell|for retail sale|paninda|pang ?benta|pang ?baligya|ibaligya)\b/;
const ownerDraw = /\b(?:owners?|personal|proprietor)(?: cash)? (?:withdrawals?|draws?|drawings?|cash out)\b|\b(?:withdrawal|transfer) (?:to|by|for) (?:the )?(?:owner|personal account)\b/;
const upkeep = /\b(?:repairs?|maintenance|servicing|service (?:charge|fee)|rentals?|rent|lease|leasing|depreciation|insurance)\b/;
const consumables = /\b(?:parts?|consumables?|supplies|ink|toner|cartridges?|filters?|cleaning|fuel)\b/;
const asset = /\b(?:(?:espresso|coffee|sewing|washing) machines?|commercial ovens?|refrigerators?|freezers?|laptops?)\b/;
const capital = /\b(?:fixed assets?|capital (?:equipment|expenditures?|assets?)|capex)\b/;
const acquisition = /\b(?:purchased?|bought|acquired|new) (?:of )?(?:\w+ ){0,2}(?:equipment|machinery|furniture|machines?)\b|\b(?:equipment|machinery|furniture) purchases?\b/;

function words(value: string) {
  return value.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

// This decision affects break-even only. The full outflow stays in cash records.
export function recoveryTreatment(categoryName: string, description: string): Treatment {
  const key = taxonomyKeyForName(categoryName);
  const item = withoutNegatedPurposes(words(description));
  const category = words(categoryName);
  const text = category + " " + item;

  if (/\bwithdrawal (?:fee|charge)s?\b/.test(text)) return "operating";
  if (categoryKind(categoryName) === "personal" || ownerDraw.test(text) || /\bfor personal use\b/.test(item)) {
    return "excluded";
  }
  if (/\b(?:loan|mortgage|financing|debt)s?\b/.test(text)) {
    const interest = /\b(?:interest|fees?|charges?|penalties|penalty)\b/.test(text);
    if (/\bprincipal\b/.test(text)) return interest ? "review" : "excluded";
    return interest ? "operating" : "review";
  }
  if (/\bwithdrawals?\b/.test(text) && !/\b(?:fee|charge)s?\b/.test(text)) return "review";

  if (multipleMonths.test(item) && ((key && stock.has(key)) || /\b(?:stock|inventory|supplies)\b/.test(item))) {
    return "bulk";
  }
  if (resale.test(item) || (key === "inventory" && !/\bfor (?:shop|store|business|office) use\b/.test(item))) {
    return "operating";
  }
  if (upkeep.test(text) || consumables.test(item)) return "operating";
  if (/\binstall?ments?\b/.test(text)) return "review";
  if (key === "equipment" || key === "office_equipment" || key === "furniture"
    || asset.test(item) || acquisition.test(text) || capital.test(text)) {
    return "excluded";
  }
  if (key === "tools" || key === "electronics" || /\b(?:equipment|machinery)\b/.test(item)
    || !category || /^uncategori[sz]ed$/.test(category)) return "review";
  return "operating";
}
