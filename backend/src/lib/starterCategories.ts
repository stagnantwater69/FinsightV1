import { taxonomyEntry, type TaxonomyKey } from "./expenseTaxonomy";
import { businessContextOf, type BusinessContext } from "./itemCategoriser";

const common: readonly TaxonomyKey[] = ["rent", "electricity", "transport", "office_supplies"];

const byBusiness: Record<BusinessContext, readonly TaxonomyKey[]> = {
  food: ["raw_materials", "packaging_materials", "fuel", "cleaning_supplies", "business_meals"],
  reseller: ["inventory", "packaging_materials", "store_supplies", "advertising"],
  agriculture: ["raw_materials", "tools", "fuel", "repairs"],
  services: ["tools", "professional_services", "software", "telecom"],
  unknown: ["bank_fees", "telecom"],
};

export function starterCategoriesFor(type: string) {
  const context = businessContextOf(type);

  return [...byBusiness[context], ...common].map((key) => {
    const entry = taxonomyEntry(key);
    const description = entry.description.replace(/ Added by FinSight from a scanned receipt\.$/, "");

    if (context === "food" && key === "raw_materials") {
      return { key, name: "Ingredients", description: "Ingredients used to prepare food for sale." };
    }
    if (context === "food" && key === "fuel") {
      return { key, name: entry.name, description: "Cooking gas and fuel for business vehicles or equipment." };
    }
    return { key, name: entry.name, description };
  });
}
