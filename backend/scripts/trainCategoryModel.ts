// From backend run node --import tsx scripts/trainCategoryModel.ts. Only synthetic development data is allowed.
import { readFileSync, writeFileSync } from "node:fs";
import { categoryFeatures } from "../src/lib/categoryModelFeatures";
import { businessUseOf } from "../src/lib/itemCategoriser";
import { EXPENSE_TAXONOMY } from "../src/lib/expenseTaxonomy";

type Example = { name: string; businessType: string; vendor: string | null; expected: string | null };
const sources = ["categoryDevelopment", "categoryBlind6", "categoryScenarios6", "categoryEvaluation7", "categoryEvaluation8"];
const classes: string[] = ["none", ...EXPENSE_TAXONOMY.map((entry) => entry.key)];
const examples = sources.flatMap((source) =>
  JSON.parse(readFileSync("tests/helpers/" + source + ".json", "utf8")) as Example[]);
const data = examples.map((row) => {
  const target = classes.indexOf(row.expected ?? "none");
  if (target < 0) throw new Error("Unknown category");
  return { target, group: row.businessType, features: categoryFeatures(row.name, businessUseOf(row.businessType), row.vendor) };
});
type Row = typeof data[number];

function fit(rows: Row[]) {
  let seed = 79;
  const counts = new Map<string, number>();
  for (const { features } of rows) {
    for (const key of features.terms.keys()) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const vectors = new Map<string, Float64Array>();
  for (const [key, n] of counts) {
    if (n >= (key.startsWith("s:") ? 3 : 2)) vectors.set(key, new Float64Array(classes.length));
  }
  const batch = rows.map(({ target, features }) => {
    const sparse: [Float64Array, number][] = [];
    for (const [key, value] of features.terms) {
      const vector = vectors.get(key);
      if (vector) sparse.push([vector, value]);
    }
    return { target, sparse };
  });
  const scores = new Float64Array(classes.length);
  for (let epoch = 0; epoch < 30; epoch++) {
    const rate = 0.19 / (1 + epoch * 0.1);
    for (let i = batch.length - 1; i > 0; i--) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const j = seed % (i + 1);
      [batch[i], batch[j]] = [batch[j]!, batch[i]!];
    }
    for (const { target, sparse } of batch) {
      scores.fill(0);
      for (const [vector, scale] of sparse) {
        for (let j = 0; j < scores.length; j++) scores[j]! += vector[j]! * scale;
      }
      let sum = 0;
      for (let j = 0; j < scores.length; j++) sum += scores[j] = Math.exp(scores[j]!);
      for (let j = 0; j < scores.length; j++) scores[j] = rate * (Number(j === target) - scores[j]! / sum);
      for (const [vector, scale] of sparse) {
        for (let j = 0; j < scores.length; j++) vector[j]! += scale * scores[j]!;
      }
    }
  }
  const weights: Record<string, number[]> = {};
  for (const [key, vector] of vectors) {
    const row: number[] = [];
    vector.forEach((weight, id) => {
      if (Math.abs(weight) >= 0.04) row.push(id, Math.round(weight * 100));
    });
    if (row.length) weights[key] = row;
  }
  return { classes, weights };
}

const model = fit(data);
console.log({ trainingRows: data.length, features: Object.keys(model.weights).length });
if (process.argv.includes("--validate")) {
  const { predictCategory } = require("../src/lib/categoryModel") as typeof import("../src/lib/categoryModel");
  const groups = new Map([...new Set(data.map((row) => row.group))].map((key, index) => [key, index % 5]));
  const totals = { medium: [0, 0, 0], low: [0, 0, 0], withheld: [0, 0, 0] };
  for (let fold = 0; fold < 5; fold++) {
    const held = (row: Row) => groups.get(row.group) === fold;
    const foldModel = fit(data.filter((row) => !held(row)));
    for (const row of data.filter(held)) {
      const pick = predictCategory(row.features, foldModel);
      totals[pick?.confidence ?? "withheld"][row.target === 0 ? 2 : pick?.key === classes[row.target] ? 0 : 1]!++;
    }
  }
  console.log("Correct, other purchase, non-purchase by confidence", totals);
} else {
  writeFileSync("src/lib/categoryModelWeights.json", JSON.stringify(model) + "\n");
}
