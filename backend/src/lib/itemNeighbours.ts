import type { ProductClass } from "./itemCategoriser";
import { LEXICON } from "./itemLexicon";
import { TRAINING_LINES } from "./itemTrainingLines";

/**
 * A fallback for receipt lines the vocabulary cannot read: the product class
 * of the most similar known line, by words and letter runs ("WHPG CRM 1L"
 * shares "crm", "1l" and the "whp" start with whipping cream lines).
 *
 * Known lines are the lexicon's phrases and TRAINING_LINES, compared as
 * TF-IDF vectors by cosine similarity. It answers only when the nearest line
 * is close enough AND clearly closer than the nearest line of any other
 * class, and never for receipt boilerplate or when the nearest line is itself
 * boilerplate ("none"). Callers treat an answer as a guess: low confidence.
 *
 * Measured on 2026-12-13 against GPT-written holdout sets (synthetic, never
 * used to pick words or the thresholds' family): it recovered 19 of 24 and
 * 10 of 17 lines the vocabulary missed, with 1 wrong item and no junk line
 * given a class. Not yet measured on real receipts.
 */

/** Similarity and lead over the runner-up class; chosen conservatively, see the note above. */
const MIN_SIMILARITY = 0.6;
const MIN_MARGIN = 0.1;

/** Whole-line receipt text that is never an item. "CHANGE" is boilerplate; "OIL CHANGE" is not. */
const BOILERPLATE = new RegExp("^(sub ?total|total( amount)?( due)?|amount (due|tendered)|change( due)?|cash|vat(able)?( sales)?"
  + "|vat exempt( sales)?|zero rated( sales)?|vat \\d+|less .*|.*\\bdisc(ount)?|senior.*|pwd.*|balance( forward)?|rewards? .*"
  + "|points? .*|cashier.*|sold to.*|customer.*|checked by.*|received by.*|prepared by.*|approved by.*|(dept|department) \\d+"
  + "|table \\d+|order (no )?\\d*|trans.*|terminal.*|pos \\d+|items? (sold|count)|qty total|misc|assorted.*|thank you.*"
  + "|salamat.*|come again|official receipt|sales invoice|delivery receipt|tin\\b.*|vat reg.*|ref(erence)? no.*"
  + "|approval code.*|buy \\d+ take \\d+|promo|voucher.*|coupon.*)$");

function tokens(text: string): string[] {
  return text.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
}

/** Whole tokens (digits kept: "555", "3in1") and the 3- to 5-letter runs of each word, edges marked. */
function features(text: string): string[] {
  const out: string[] = [];
  for (const token of tokens(text)) {
    out.push(`w:${token}`);
    if (token.length < 3 || !/[a-z]/.test(token)) continue;
    const padded = `^${token}$`;
    for (const n of [3, 4, 5]) for (let i = 0; i + n <= padded.length; i++) out.push(padded.slice(i, i + n));
  }
  return out;
}

interface Model {
  ids: Map<string, number>;
  idf: number[];
  /** feature id -> [example index, weight] */
  index: Map<number, [number, number][]>;
  classes: string[];
}

function build(): Model {
  const examples: [string, string][] = [
    ...LEXICON.map(({ phrase, cls }) => [phrase, cls] as [string, string]),
    ...Object.entries(TRAINING_LINES).flatMap(([cls, lines]) => lines.map((line) => [line, cls] as [string, string])),
  ];
  const ids = new Map<string, number>();
  const df: number[] = [];
  const docs = examples.map(([text]) => {
    const counts = new Map<number, number>();
    for (const f of features(text)) {
      let id = ids.get(f);
      if (id === undefined) { id = ids.size; ids.set(f, id); df.push(0); }
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    for (const id of counts.keys()) df[id]! += 1;
    return counts;
  });
  const idf = df.map((d) => Math.log((examples.length + 1) / (d + 1)) + 1);
  const index = new Map<number, [number, number][]>();
  docs.forEach((counts, doc) => {
    for (const [id, weight] of weigh(counts, idf)) {
      const postings = index.get(id) ?? [];
      postings.push([doc, weight]);
      index.set(id, postings);
    }
  });
  return { ids, idf, index, classes: examples.map(([, cls]) => cls) };
}

/** Log-scaled term frequency times IDF, L2-normalised. */
function weigh(counts: Map<number, number>, idf: number[]): Map<number, number> {
  const weights = new Map<number, number>();
  let norm = 0;
  for (const [id, tf] of counts) {
    const w = (1 + Math.log(tf)) * idf[id]!;
    weights.set(id, w);
    norm += w * w;
  }
  norm = Math.sqrt(norm) || 1;
  for (const [id, w] of weights) weights.set(id, w / norm);
  return weights;
}

// Built on first use (about a quarter of a second), not at import: most callers never need it.
let model: Model | undefined;

/** The product class of the closest known line, or null when nothing is close and clear enough. */
export function neighbourClassOf(itemName: string): ProductClass | null {
  if (BOILERPLATE.test(tokens(itemName).join(" "))) return null;
  model ??= build();
  const counts = new Map<number, number>();
  for (const f of features(itemName)) {
    const id = model.ids.get(f);
    if (id !== undefined) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const similarity = new Map<number, number>();
  for (const [id, w] of weigh(counts, model.idf)) {
    for (const [doc, dw] of model.index.get(id) ?? []) similarity.set(doc, (similarity.get(doc) ?? 0) + w * dw);
  }
  const bestByClass = new Map<string, number>();
  for (const [doc, sim] of similarity) {
    const cls = model.classes[doc]!;
    if (sim > (bestByClass.get(cls) ?? 0)) bestByClass.set(cls, sim);
  }
  const [first, second] = [...bestByClass].sort((a, b) => b[1] - a[1]);
  if (!first || first[0] === "none" || first[1] < MIN_SIMILARITY || first[1] - (second?.[1] ?? 0) < MIN_MARGIN) return null;
  return first[0] as ProductClass;
}
