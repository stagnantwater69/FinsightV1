import { describe, expect, it } from "vitest";
import { categoriseReceiptLines, productClassOf } from "../../src/lib/itemCategoriser";
import { neighbourClassOf } from "../../src/lib/itemNeighbours";

describe("the nearest-neighbour fallback", () => {
  it.each([
    ["PCHAY TAGALOG 2TALI", "staple_food"],
    ["CROISSANT DOUGH FRZ", "staple_food"],
  ])("reads %s, which the vocabulary cannot, as %s", (name, cls) => {
    expect(productClassOf(name)).toBeNull();
    expect(neighbourClassOf(name)).toBe(cls);
  });

  it.each(["TOTAL", "CHANGE", "MISC", "ALFAMART", "PUREGOLD PRICE CLUB", "BALANCE FORWARD", "CASHIER: ANA",
    "THANK YOU COME AGAIN", "DEPARTMENT 09", "XQ7 ZZ", "BUY 1 TAKE 1", "SOLD TO: JUAN DELA CRUZ"])(
    "leaves receipt text that is not an item alone: %s", (name) => {
      expect(neighbourClassOf(name)).toBeNull();
    },
  );

  it("files a guessed line at low confidence with its own reason", () => {
    const [decision] = categoriseReceiptLines([{ name: "CROISSANT DOUGH FRZ", quantity: 1 }], { businessType: "Bakery", vendor: null });
    expect(decision).toMatchObject({ key: "raw_materials", confidence: "low", reason: "Guessed from similar item names. Check it." });
  });

  it("does not let guessed lines turn a receipt into a restock", () => {
    // Two vocabulary-read lines are not a restock; two more guessed lines must not tip it over.
    const lines = [
      { name: "SAFEGUARD SOAP", quantity: 1 },
      { name: "PCHAY TAGALOG 2TALI", quantity: 12 },
      { name: "CROISSANT DOUGH FRZ", quantity: 12 },
    ];
    const decisions = categoriseReceiptLines(lines, { businessType: "Sari-sari store", vendor: null });
    expect(decisions[0]?.key).toBe("inventory");
    expect(decisions[0]?.confidence).toBe("low");
  });
});
