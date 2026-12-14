import { categoryFeatures } from "./categoryModelFeatures";
import { EXPENSE_TAXONOMY } from "./expenseTaxonomy";
import weights from "./categoryModelWeights.json";

type Model = { classes: string[]; weights: Record<string, number[]> };
type Features = ReturnType<typeof categoryFeatures>;
const categories = new Map(EXPENSE_TAXONOMY.map((entry) => [String(entry.key), entry]));
const background = new Set(["own", "household", "company", "people", "counter", "broken"]);

// A vendor or business profile may corroborate an item, but cannot provide all its evidence.
export function predictCategory({ terms, tags }: Features, model: Model = weights) {
  if (tags.has("record")) return null;
  const scores = new Float64Array(model.classes.length);
  const support = new Float64Array(scores.length);
  const hits = new Uint8Array(scores.length);
  for (const [term, scale] of terms) {
    const pairs = model.weights[term];
    if (!pairs) continue;
    const direct = term.startsWith("w:") || (term.startsWith("c:") && !background.has(term.slice(2)));
    for (let i = 0; i < pairs.length; i += 2) {
      const index = pairs[i]!;
      const value = scale * pairs[i + 1]! / 100;
      scores[index]! += value;
      if (direct && value > 0.15) {
        support[index]! += value;
        hits[index]!++;
      }
    }
  }
  let best = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i]! > scores[best]!) best = i;
  const category = categories.get(model.classes[best]!);
  if (!category || support[best]! < 0.55) return null;
  let total = 0;
  let runner = -Infinity;
  for (let i = 0; i < scores.length; i++) {
    total += Math.exp(scores[i]! - scores[best]!);
    if (i !== best) runner = Math.max(runner, scores[i]!);
  }
  const share = 1 / total;
  const margin = scores[best]! - runner;
  if (share < 0.6 || margin < 1.2) return null;
  const strong = share >= 0.9 && margin >= 2.2 && (hits[best]! >= 2 || support[best]! >= 2.5);
  const confidence = strong && category.kind === "business" ? "medium" as const : "low" as const;
  return { key: category.key, confidence, share };
}

export function categoryFromMeaning(...input: Parameters<typeof categoryFeatures>) {
  const description = input[0].trim().toLowerCase();
  if (!/\s/.test(description) || /^(?:assorted|misc|general|various|other|unknown) (?:items?|supplies|products?|goods)$/.test(description)) return null;
  if (/\b(?:on hand|quantity left|physical count|stock count|stock level|opening|closing|beginning|ending|balance|inventory count|sku|serial|tracking|waybill no|batch no|claim stub|counter reading|meter reading|ready for|for pickup|pick up date|dispatch date|order number|delivery (?:time|date|address|status|receipt)|scheduled|estimated|estimate only|no charge|free delivery|free shipping|returned|refunded|issued by|received by|processed by|delivered by|received from|liquidation|deposit received|sales report|total sales|amount due|customer copy|void|cancelled)\b/.test(description)) return null;
  const features = categoryFeatures(...input);
  if (!features.tags.size) return null;
  const prediction = predictCategory(features);
  if (!prediction) return null;
  const [, profile] = input;
  const { tags } = features;
  if (prediction.key === "raw_materials" && profile.context !== "food" && profile.context !== "agriculture"
    && !["production", "tailoring", "repair", "printing"].includes(profile.specialty ?? "")
    && !tags.has("manufacture") && !tags.has("prep")) return null;
  if (prediction.key === "inventory" && profile.context !== "reseller" && !tags.has("stocked")) return null;
  if (prediction.key === "professional_services" && /\blegal\b/.test(description)
    && /\b(?:size|paper|pad|file|folder|envelope)\b/.test(description)) return null;
  if (prediction.key === "transport" && !/\b(?:paid|payment|bayad|binayad|gasto|fare|fees?|charges?|expense|cost|plete|plite|pasahe|pamasahe|hakot|rider|habal|to (?:the )?(?:customer|client|supplier|buyer))\b/.test(description)) return null;
  if (prediction.key === "inventory" && !tags.has("stocked") && !features.terms.has("counted")
    && !features.terms.has("weighed") && !/\b(?:order|dozen|box|case|carton|bundle|kg|pcs|pack|stock|assorted)\b/.test(description)) return null;
  if (prediction.key === "equipment" && (!tags.has("machine") || prediction.confidence === "low")) return null;
  if (prediction.key === "repairs" && /\b(?:bank|account|acct|merchant|card|remittance)\b/.test(description)) return null;
  if (prediction.key === "business_meals" && !tags.has("people") && !tags.has("company")) return null;
  if (tags.has("household") && categories.get(prediction.key)?.kind === "business") return null;
  if (categories.get(prediction.key)?.kind === "personal" && !tags.has("household") && !tags.has("own")) return null;
  return prediction;
}
