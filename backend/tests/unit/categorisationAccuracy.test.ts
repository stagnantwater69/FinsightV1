import { describe, expect, it } from "vitest";
import { categoryFromSimilarHistory } from "../../src/lib/categoryHistory";
import { categoriseReceiptLines, filesGoodsAsStock, productClassOf, vendorTypeOf } from "../../src/lib/itemCategoriser";
import { CHALLENGE_DEV, CHALLENGE_HOLDOUT } from "../helpers/categorisationChallenge";
import { CHALLENGE_2_DEV, CHALLENGE_2_HOLDOUT } from "../helpers/categorisationChallenge2";
import { neighbourClassOf } from "../../src/lib/itemNeighbours";
import { HELD_OUT, TUNING, type LabelledItem } from "../helpers/categorisationLabels";

function score(items: LabelledItem[], read: (name: string) => string | null = productClassOf) {
  const wrong: string[] = [];
  let unclassified = 0;
  for (const [name, expected] of items) {
    const got = read(name);
    if (got === null) {
      if (expected !== null) unclassified += 1;
    } else if (got !== expected) {
      wrong.push(`${name}: ${got}, expected ${expected}`);
    }
  }
  return { total: items.length, unclassified, wrong };
}

/**
 * Ceilings, lowered whenever a change improves on them. Before the vocabulary
 * and OCR-tolerance work the same sets scored 56 unclassified and 2 wrong
 * (tuning), 30 unclassified and 5 wrong (held-out).
 *
 * Real receipts are not in the repo. Against 238 confirmed lines from one
 * test account, scored without owner history, lines with no decision went
 * from 60 to 7. Words were then added from those same lines, so that figure
 * is a fit, not a held-out result.
 *
 * The challenge sets (2026-12-08) scored 30 unclassified / 25 wrong (dev) and
 * 39 / 26 (holdout) before the GPT-drafted lexicon and the tie-break by match
 * end, and the per-phrase scorer. Dev was then read to add words, so only the
 * holdout drop is honest.
 *
 * The 2026-12-13 lexicon round (3,760 more phrases) took them to the figures
 * below; the second challenge set scored 29 / 21 (dev) and 33 / 15 (holdout)
 * before it.
 */
const CEILING = {
  tuning: { unclassified: 0, wrong: 0 },
  heldOut: { unclassified: 5, wrong: 3 },
  challengeDev: { unclassified: 0, wrong: 1 },
  challengeHoldout: { unclassified: 17, wrong: 13 },
  challenge2Dev: { unclassified: 1, wrong: 3 },
  challenge2Holdout: { unclassified: 24, wrong: 9 },
};

describe("item classification on the labelled sets", () => {
  it.each([
    ["tuning", TUNING, CEILING.tuning],
    ["held-out", HELD_OUT, CEILING.heldOut],
    ["challenge dev", CHALLENGE_DEV, CEILING.challengeDev],
    ["challenge holdout", CHALLENGE_HOLDOUT, CEILING.challengeHoldout],
    ["second challenge dev", CHALLENGE_2_DEV, CEILING.challenge2Dev],
    ["second challenge holdout", CHALLENGE_2_HOLDOUT, CEILING.challenge2Holdout],
  ] as const)("%s: no more unclassified or wrongly classified lines than recorded", (label, items, ceiling) => {
    const result = score(items);
    console.log(`${label}: ${result.total} lines, ${result.unclassified} unclassified, ${result.wrong.length} wrong`);
    for (const line of result.wrong) console.log(`  wrong: ${line}`);
    expect(result.wrong.length).toBeLessThanOrEqual(ceiling.wrong);
    expect(result.unclassified).toBeLessThanOrEqual(ceiling.unclassified);
  });
});

/** The same sets read the way categoriseReceiptLines reads them: the vocabulary, then the nearest-neighbour guess. */
const WITH_NEIGHBOURS = {
  tuning: { unclassified: 0, wrong: 0 },
  heldOut: { unclassified: 5, wrong: 3 },
  challengeDev: { unclassified: 0, wrong: 2 },
  challengeHoldout: { unclassified: 6, wrong: 14 },
  challenge2Dev: { unclassified: 0, wrong: 3 },
  challenge2Holdout: { unclassified: 5, wrong: 9 },
};

describe("item classification with the nearest-neighbour fallback", () => {
  it.each([
    ["tuning", TUNING, WITH_NEIGHBOURS.tuning],
    ["held-out", HELD_OUT, WITH_NEIGHBOURS.heldOut],
    ["challenge dev", CHALLENGE_DEV, WITH_NEIGHBOURS.challengeDev],
    ["challenge holdout", CHALLENGE_HOLDOUT, WITH_NEIGHBOURS.challengeHoldout],
    ["second challenge dev", CHALLENGE_2_DEV, WITH_NEIGHBOURS.challenge2Dev],
    ["second challenge holdout", CHALLENGE_2_HOLDOUT, WITH_NEIGHBOURS.challenge2Holdout],
  ] as const)("%s: no more unclassified or wrongly classified lines than recorded", (_label, items, ceiling) => {
    const result = score(items, (name) => productClassOf(name) ?? neighbourClassOf(name));
    expect(result.wrong.length).toBeLessThanOrEqual(ceiling.wrong);
    expect(result.unclassified).toBeLessThanOrEqual(ceiling.unclassified);
  });
});

describe("a longer phrase or a later noun decides, not a word inside it", () => {
  it.each([
    ["DISH SOAP", "cleaning"],
    ["PAPER NAPKIN", "household"],
    ["DOVE MEN CARE BODYWASH", "personal_care"],
    ["SAGING SHAMPOO", "personal_care"],
    ["MONAMI BALLPEN", "office_supply"],
    ["SABON PANLABA", "cleaning"],
    ["KAPE BARAKO", "staple_food"],
    ["CHESTERFIELD SOFA", "furniture"],
    ["CHICKEN FEEDS KG", "agri_input"],
    ["BEEF LOAF 150G", "staple_food"],
    ["CUP NOODLES", "staple_food"],
    ["PAPER CUP 50S", "packaging"],
    ["MAYORS PERMIT", "license"],
    ["STUDENT LABORATORY FEE", "school"],
    ["PETROLATUM JELLY", "personal_care"],
  ] as const)("reads %s as %s", (name, cls) => {
    expect(productClassOf(name)).toBe(cls);
  });
});

describe("forgiving an OCR slip", () => {
  it("reads through a swapped glyph, and asks the owner to check", () => {
    const [decision] = categoriseReceiptLines([{ name: "B0ND PAPER A4", quantity: 1 }], { businessType: "Services", vendor: null });
    expect(decision).toMatchObject({ key: "office_supplies", confidence: "low" });
    expect(decision!.reason).toMatch(/misprinted/);
  });

  it.each(["SERVICE CHARGES", "MARKET FEE", "POSTAL ID", "GROWER PELLETS X"])("does not stretch %s to a neighbouring word", (name) => {
    expect(productClassOf(name)).not.toBe("electronics");
    expect(productClassOf(name)).not.toBe("office_supply");
    expect(productClassOf(name)).not.toBe("advertising");
    expect(productClassOf(name)).not.toBe("snack_drink");
  });

  it("leaves sizes alone", () => {
    expect(productClassOf("X 155G 50S")).toBeNull();
  });

  it("parts a run-together size without inventing a class", () => {
    expect(productClassOf("ABC12XYZ34")).toBeNull();
    expect(productClassOf("NES 3n1 ORIG 20g/10s/52")).toBe("staple_food");
  });
});

describe("names and wares from confirmed receipts", () => {
  it.each([
    ["GAR WhiteBreadRS", "staple_food"],
    ["8742 PEELER", "kitchenware"],
    ["HX116/CFZ-15 CHOPPING BOARD", "kitchenware"],
    ["BA09039 cable tie 75s", "hardware"],
    ["KOKO KRUNCH 15g/288", "staple_food"],
    ["FemmeTsu2Ply250", "household"],
    ["FemmeTsu2P1y250", "household"],
    ["6 NEST CHUC SAVERS PK 180ml/6", "snack_drink"],
    ["Water Consumption", "water"],
    ["Sulit Spare Ribs", "staple_food"],
    ["grande", null],
    ["RHS", null],
  ])("reads %s as %s", (name, cls) => {
    expect(productClassOf(name)).toBe(cls);
  });

  it("files kitchen wares as equipment", () => {
    const [decision] = categoriseReceiptLines([{ name: "8742 PEELER", quantity: 1 }], { businessType: "Food business", vendor: null });
    expect(decision).toMatchObject({ key: "equipment", kind: "business" });
  });
});

describe("shops named by their operating company", () => {
  it.each([
    ["WENPHIL CORPORATION", "restaurant"],
    ["GOLDEN ARCHES DEVELOPMENT CORPORATION", "restaurant"],
    ["DUNKIN' DONUTS", "restaurant"],
    ["southstardrug", "pharmacy"],
    ["THE MARKETPLACE", "supermarket"],
    ["LA NUEVA SUPERMART INC.", "supermarket"],
    ["ABC TRADING", null],
  ])("reads %s as %s", (vendor, type) => {
    expect(vendorTypeOf(vendor)).toBe(type);
  });
});

describe("an owner who files shop goods as stock", () => {
  const filed = (categoryName: string, count: number) =>
    Array.from({ length: count }, (_, i) => ({ description: `LUCKY ME PANCIT CANTON ${i}`, categoryName }));

  it("is recognised from ten lines, four in five under Inventory", () => {
    expect(filesGoodsAsStock([...filed("Inventory", 8), ...filed("Raw Materials", 2)])).toBe(true);
    expect(filesGoodsAsStock([...filed("Inventory", 7), ...filed("Raw Materials", 3)])).toBe(false);
    expect(filesGoodsAsStock(filed("Inventory", 9))).toBe(false);
  });

  it("files a food business's groceries as stock instead of ingredients", () => {
    const line = [{ name: "LUCKY ME PANCIT CANTON", quantity: 1 }];
    const context = { businessType: "Food business", vendor: null };
    expect(categoriseReceiptLines(line, context)[0]!.key).toBe("raw_materials");
    expect(categoriseReceiptLines(line, { ...context, stocksGoods: true })[0]).toMatchObject({ key: "inventory", confidence: "low" });
  });
});

describe("the same product in another size", () => {
  const choice = (description: string, categoryId: number) => ({ description, vendor: null, categoryId, categoryName: `C${categoryId}` });

  it("follows two confirmed rows that agree", () => {
    const history = [choice("SAFEGUARD BAR WHITE 60G", 7), choice("SAFEGUARD BAR WHITE 135G", 7)];
    expect(categoryFromSimilarHistory(history, "SAFEGUARD BAR WHITE 175G")?.categoryId).toBe(7);
  });

  it("offers nothing from one row, or from rows that disagree", () => {
    expect(categoryFromSimilarHistory([choice("SAFEGUARD BAR WHITE 60G", 7)], "SAFEGUARD BAR WHITE 175G")).toBeNull();
    const split = [choice("RICE 25KG", 7), choice("RICE 5KG", 8)];
    expect(categoryFromSimilarHistory(split, "RICE 10KG")).toBeNull();
  });

  it("offers nothing when only sizes are left to compare", () => {
    expect(categoryFromSimilarHistory([choice("25KG", 7), choice("5KG", 7)], "10KG")).toBeNull();
  });
});
