import { expect, it } from "vitest";
import { previewCsv } from "../../src/services/csvImport.service";

it("does not count a row the owner marked not a duplicate, but still flags the next repeat", () => {
  const rows = Buffer.from(
    ["date,description,amount", "2026-10-01,Supplier stocks,1400", "2026-10-01,Supplier stocks,1400", "2026-10-01,Supplier stocks,1400"].join("\n") + "\n",
  );
  const options = { recordType: "expense" as const, columnMapping: { date: "date", description: "description", amount: "amount" } };
  expect(previewCsv(rows, options).validation?.duplicateRows).toEqual([3, 4]);
  expect(previewCsv(rows, { ...options, corrections: { "3": { notDuplicate: true } } }).validation?.duplicateRows).toEqual([4]);
});
