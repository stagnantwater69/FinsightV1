/**
 * DEMO MODE — for presenting how Ask FinSight checks its own answers.
 *
 *   npm run demo:ai-checks
 *
 * Runs offline: no database, no model provider, no API key. The "model" here
 * is a script that deliberately writes a wrong figure, so the audience can
 * watch FinSight's real answer checker (aiAnswer.service groundAnswer) catch
 * it. It shows HOW the checker behaves on these cases. It is not a measure of
 * live accuracy and must not be presented as one.
 *
 * Part 2 shows that English and Taglish questions resolve to the same dates,
 * using the chat's real period reader (lib/questionPeriod).
 */
import { groundAnswer, type RecordReference } from "../src/services/aiAnswer.service";
import type { AskInput, AskResult } from "../src/services/ai.service";
import { extractQuestionPeriod } from "../src/lib/questionPeriod";

/** Question pairs that must resolve to the same period. Also asserted in tests/unit/demoAiChecks.test.ts. */
export const TAGLISH_PAIRS: [english: string, taglish: string][] = [
  ["How much did I spend this month?", "Magkano ang gastos ko ngayong buwan?"],
  ["What were my expenses last week?", "Ano ang gastos ko nakaraang linggo?"],
  ["What did I spend last month?", "Magkano ang nagastos ko noong isang buwan?"],
  ["Show my sales this week", "Ipakita ang benta ko ngayong linggo"],
  ["What did I spend in the last 7 days?", "Magkano ang gastos ko sa nakaraang 7 araw?"],
  ["What are my all-time expenses?", "Ano ang gastos ko lahat ng panahon?"],
];

const CONTEXT = [
  "Rent this month: PHP 8,000.00 [ref:e1]",
  "Supplies this month: PHP 3,250.00 [ref:e2]",
].join("\n");
const REFERENCES = new Map<string, RecordReference>([
  ["[ref:e1]", { kind: "record", recordType: "expense", id: 101, label: "Stall rent", amount: 8000, date: "2026-12-01" }],
  ["[ref:e2]", { kind: "record", recordType: "expense", id: 102, label: "Cups and lids", amount: 3250, date: "2026-12-03" }],
]);

function scriptedModel(drafts: string[]) {
  let round = 0;
  return async (input: AskInput): Promise<AskResult> => {
    round += 1;
    const draft = drafts.shift()!;
    if (input.revisionNote) console.log(`  Checker → model: ${input.revisionNote.split(". Copy the figure")[0]}`);
    console.log(`  Model draft ${round}: "${draft}"`);
    return { answer: draft, provider: "gemini" };
  };
}

async function replay(title: string, question: string, drafts: string[]) {
  console.log(`\n${title}\n  Owner asks: "${question}"`);
  const result = await groundAnswer(scriptedModel(drafts), {
    context: CONTEXT, question, references: REFERENCES, period: "December 2026", periodSource: "question",
  });
  console.log(`  Owner sees: "${result.answer}"`);
  console.log(`  Amount check: ${result.metadata.amountCheck}`);
  for (const step of result.metadata.trace ?? []) console.log(`    · ${step}`);
}

async function main() {
  console.log("DEMO MODE — scripted model, real FinSight checker. Not a live accuracy measure.");

  await replay(
    "1. Correct on the first try",
    "How much was my rent this month?",
    ["Your stall rent this month was PHP 8,000.00 [ref:e1]."],
  );
  await replay(
    "2. A wrong figure, caught and rewritten",
    "How much was my rent this month?",
    ["Your stall rent this month was PHP 9,500.00.", "Your stall rent this month was PHP 8,000.00 [ref:e1]."],
  );
  await replay(
    "3. Wrong twice, so the sentence is removed rather than shown",
    "How much did supplies cost this month?",
    ["Supplies cost PHP 4,000.00 this month.", "Supplies cost about PHP 4,000.00 this month."],
  );

  const today = new Date(Date.UTC(2026, 11, 8));
  console.log("\nEnglish and Taglish, read the same way (today = 2026-12-08):");
  for (const [english, taglish] of TAGLISH_PAIRS) {
    const a = extractQuestionPeriod(english, today);
    const b = extractQuestionPeriod(taglish, today);
    const same = JSON.stringify(a?.selection) === JSON.stringify(b?.selection);
    console.log(`  ${same ? "same" : "DIFFERENT"}  ${a?.label ?? "no period"}\n        "${english}"\n        "${taglish}"`);
  }
}

if (require.main === module) void main();
