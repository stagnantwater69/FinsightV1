import { describe, expect, it } from "vitest";
import { buildFixture, pickForLabelling, type ExportedLine, type LinesFile } from "../../scripts/category-labelling";

const data: LinesFile = {
  exportedAt: "2026-12-13T00:00:00.000Z",
  profiles: [
    { id: 40, businessType: "Food business", categories: [{ id: 900, name: "Ingredients", description: null }, { id: 901, name: "Fuel", description: "LPG" }] },
    { id: 41, businessType: "Sari-sari store", categories: [{ id: 950, name: "Inventory", description: null }] },
    { id: 42, businessType: "Services", categories: [{ id: 960, name: "Tools", description: null }] },
  ],
  lines: [
    { key: "item:1", profileId: 40, source: "receipt", description: "HARINA 1KG", vendor: "Market A", categoryId: 900, at: "2026-12-01T00:00:00.000Z" },
    { key: "item:2", profileId: 40, source: "receipt", description: "GASUL REFILL", vendor: null, categoryId: 900, at: "2026-12-01T00:00:00.001Z" },
    { key: "item:3", profileId: 40, source: "receipt", description: "VATABLE SALES", vendor: null, categoryId: 900, at: "2026-12-01T00:00:00.002Z" },
    { key: "expense:7", profileId: 40, source: "typed", description: "harina  1kg", vendor: null, categoryId: 900, at: "2026-12-02T00:00:00.000Z" },
    { key: "expense:8", profileId: 41, source: "csv", description: "Coke 1.5L", vendor: null, categoryId: 950, at: "2026-12-02T00:00:00.000Z" },
    { key: "expense:9", profileId: 42, source: "typed", description: "Wrench", vendor: null, categoryId: 999, at: "2026-12-02T00:00:00.000Z" },
  ],
  queue: [],
};

describe("building the evaluation fixture from labels", () => {
  const fixture = buildFixture(data, {
    "item:1": { verdict: "owner" },
    "item:2": { verdict: "other", categoryId: 901 },
    "item:3": { verdict: "skip" },
    "expense:8": { verdict: "unsure" },
  });

  it("scores labelled lines against the corrected category and keeps the rest as history only", () => {
    expect(fixture.profiles[0]!.expenses).toEqual([
      { sequence: 1, description: "HARINA 1KG", vendor: "Market A", categoryId: 1, cohort: "new-purchase", evaluate: true },
      { sequence: 2, description: "GASUL REFILL", categoryId: 2, cohort: "new-purchase", evaluate: true },
      { sequence: 3, description: "harina  1kg", categoryId: 1, cohort: "repeat", evaluate: false },
    ]);
    expect(fixture.profiles[1]!.expenses).toEqual([{ sequence: 1, description: "Coke 1.5L", categoryId: 3, cohort: "new-purchase", evaluate: false }]);
  });

  it("replaces every database id and drops profiles with nothing left", () => {
    expect(fixture.provenance).toBe("anonymized-owner-reviewed");
    expect(fixture.profiles.map((p) => p.id)).toEqual([1, 2]);
    expect(fixture.profiles[0]!.categories).toEqual([{ id: 1, name: "Ingredients" }, { id: 2, name: "Fuel", description: "LPG" }]);
    expect(JSON.stringify(fixture)).not.toMatch(/"(?:item|expense):|\b9\d\d\b/);
  });
});

describe("choosing which lines to ask about", () => {
  const line = (key: string, source: ExportedLine["source"], description: string, profileId = 1): ExportedLine =>
    ({ key, profileId, source, description, vendor: null, categoryId: 1, at: "2026-12-01T00:00:00.000Z" });

  it("asks about every receipt and typed line, and each distinct CSV row once, at most 40 per business", () => {
    const csv = Array.from({ length: 100 }, (_, i) => line(`expense:${i}`, "csv", `Item ${i % 60}`));
    const queue = pickForLabelling([line("item:1", "receipt", "RICE"), line("expense:500", "typed", "Gas"), ...csv]);
    expect(queue).toEqual(expect.arrayContaining(["item:1", "expense:500"]));
    expect(queue.filter((k) => k.startsWith("expense:") && k !== "expense:500")).toHaveLength(40);
    expect(new Set(queue).size).toBe(queue.length);
    expect(queue.filter((k) => Number(k.split(":")[1]) >= 60 && k !== "expense:500")).toEqual([]);
  });

  it("gives the same order every time", () => {
    const lines = Array.from({ length: 30 }, (_, i) => line(`item:${i}`, "receipt", `x${i}`));
    expect(pickForLabelling(lines)).toEqual(pickForLabelling([...lines].reverse()));
  });
});
