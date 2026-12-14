import { describe, expect, it } from "vitest";
import { taxonomyKeyForName } from "../../src/lib/expenseTaxonomy";
import { createImportCategoriser } from "../../src/lib/importCategoriser";
import { categoriseReceiptLines, uncertainPurposeChoices } from "../../src/lib/itemCategoriser";
import { starterCategoriesFor } from "../../src/lib/starterCategories";

describe("the purpose of an unfamiliar product", () => {
  it.each([
    ["Photo studio", "Digital copier for client proofs", "office_equipment"],
    ["Design studio", "Printer repair service fee", "repairs"],
    ["Cafe", "Emborg WHIP CRM 1L", "raw_materials"],
    ["Bakeshop", "PET CLR CUP 8OZ 100S", "packaging_materials"],
    ["Office", "Epson 003 CMYK set", "printing_supplies"],
    ["Restaurant", "Domex TBOWL CLNR", "cleaning_supplies"],
    ["Bakery", "Dishwash liquid calamansi 800ml", "cleaning_supplies"],
    ["Cafe", "MeadowArc UHT milk 1L", "raw_materials"],
    ["Grocery", "MeadowArc UHT milk 1L", "inventory"],
    ["Accounting firm", "Milk for the staff", "business_meals"],
    ["Tailoring shop", "Cotton fabric 3 yards", "raw_materials"],
    ["Textile retailer", "Cotton fabric 3 yards", "inventory"],
    ["Cleaning service", "Cotton fabric for cleaning windows", "store_supplies"],
    ["Clothing maker", "Polyester twill roll navy", "raw_materials"],
    ["Ceramics studio", "Porcelain clay 4kg", "raw_materials"],
    ["Handmade candle workshop", "Soy wax flakes 5kg", "raw_materials"],
    ["Fish grow-out pond", "Bangus fingerlings 1000 pcs", "raw_materials"],
    ["Rice and feed dealer", "Hog grower pellets 50kg", "inventory"],
    ["Buko juice cart", "PET cups with dome lids 24oz", "packaging_materials"],
    ["Coffee roastery", "Kraft coffee bags with valve", "packaging_materials"],
    ["Coffee roastery", "Green arabica beans 8kg", "raw_materials"],
    ["Bakery", "20 kg bag of bread flour", "raw_materials"],
    ["Sari-sari store", "Freezer for storing popsicles", "equipment"],
    ["Furniture maker", "Cordless rotary cutter", "tools"],
    ["Nail salon", "Disposable nitrile gloves 50 pairs", "store_supplies"],
    ["Textile retailer", "Fabric scissors for cutting samples", "tools"],
    ["Water refilling station", "Heat shrink bottle caps", "packaging_materials"],
    ["Dressmaking", "Gipaayo ang zipper foot sa makina", "repairs"],
    ["Pizza delivery kitchen", "Mozza shreds for pizzas", "raw_materials"],
    ["T-shirt printing", "Blank shirts for heat transfer", "raw_materials"],
    ["Digital printing", "Ecotank cyan ink refill", "printing_supplies"],
    ["Market stall", "Bayad sa pag ayo sa timbangan", "repairs"],
    ["Bakery", "Pamahaw sa mga trabahante", "business_meals"],
    ["Handicrafts maker", "Tina pangkulay ng abaka", "raw_materials"],
    ["Bakery", "Kraft bread bags pangbalot", "packaging_materials"],
    ["Grocery", "Chest freezer for resale", "inventory"],
    ["Bakery", "Tablets for taking customer orders", "electronics"],
    ["Catering", "OXO coffee grinder", "equipment"],
    ["School supplies shop", "BIC blue pens for retail display", "inventory"],
    ["Soap manufacturer", "Coconut oil for making soap", "raw_materials"],
  ])("%s buying %s", (businessType, name, expected) => {
    const categories = starterCategoriesFor(businessType).map((category, id) => ({ ...category, id: id + 1 }));
    const receipt = categoriseReceiptLines([{ name, quantity: 1 }], { businessType, vendor: null })[0];
    expect(receipt?.key).toBe(expected);
    const csv = createImportCategoriser({ businessType, categories, history: [] }).read(name);
    expect(csv.specificKey).toBe(expected);
    expect(csv.confidence).not.toBe("high");
    if (categories.some((c) => c.key === expected)) expect(taxonomyKeyForName(csv.name)).toBe(expected);
  });

  it.each(["Textile retailer", "Coffee roastery", "Artisan soap maker", "Plant nursery", "Custom ceramics studio",
    "Contract sewing", "Print shop", "Plumbing services", "Local fish pond", "Pasta takeaway kitchen"])("offers a relevant starter list for %s", (type) => {
    const keys = starterCategoriesFor(type).map((category) => category.key);
    expect(keys).toContain(type === "Textile retailer" ? "inventory" : "raw_materials");
    expect(keys.length).toBeLessThanOrEqual(20);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(["Inkjet printer page count 2034", "Digital copier asset ID P-002", "Scanner serial number Q-44",
    "Photocopier meter reading 041", "Total no of items 19", "Order #882 Take Out", "Next appointment 12 Jan", "WARRANTY VOID IF SEAL IS BROKEN",
    "Sukat sa baywang 31 inches", "Total number of items 50"])("withholds %s at a recognizable vendor", (name) => {
    const vendor = "Petron";
    expect(categoriseReceiptLines([{ name, quantity: 1 }], { businessType: "Cafe", vendor })[0]).toBeNull();
    expect(createImportCategoriser({ businessType: "Cafe", categories: [], history: [] }).decide(null, name, vendor).source).toBe("none");
  });

  it("keeps unsupported fabric usage open for clarification", () => {
    const categories = [{ id: 31, name: "Inventory" }, { id: 42, name: "Raw Materials" }];
    const options = uncertainPurposeChoices("Woven fabric", "raw_materials", categories);
    expect(options?.map((x) => x.categoryId).sort()).toEqual([31, 42]);
    expect(uncertainPurposeChoices("Woven fabric", "raw_materials", categories.slice(1))).toBeNull();
  });
});
