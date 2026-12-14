import { categoryDescription, taxonomyEntry, type TaxonomyKey } from "./expenseTaxonomy";
import { businessUseOf, type BusinessContext } from "./itemCategoriser";

type Specialty = NonNullable<ReturnType<typeof businessUseOf>["specialty"]>;
const common: readonly TaxonomyKey[] = [
  "rent", "electricity", "water", "transport", "telecom", "office_supplies", "bank_fees", "licenses",
];

const byBusiness: Record<BusinessContext, readonly TaxonomyKey[]> = {
  food: ["raw_materials", "packaging_materials", "fuel", "cleaning_supplies", "business_meals", "equipment",
    "repairs", "tools", "advertising", "salaries", "furniture", "store_supplies"],
  reseller: ["inventory", "packaging_materials", "store_supplies", "advertising", "equipment", "repairs",
    "cleaning_supplies", "salaries", "software", "furniture"],
  agriculture: ["raw_materials", "tools", "fuel", "repairs", "equipment", "packaging_materials", "professional_services",
    "salaries", "insurance", "interest", "store_supplies", "business_taxes"],
  services: ["tools", "professional_services", "software", "equipment", "repairs", "store_supplies", "cleaning_supplies",
    "advertising", "salaries"],
  unknown: ["equipment", "repairs", "professional_services", "software", "store_supplies"],
};

const bySpecialty: Partial<Record<Specialty, readonly TaxonomyKey[]>> = {
  lodging: ["store_supplies", "cleaning_supplies", "furniture", "insurance", "fuel"],
  fitness: ["equipment", "cleaning_supplies", "training", "insurance", "electronics"],
  laundry: ["cleaning_supplies", "water", "equipment", "repairs", "packaging_materials", "fuel", "furniture"],
  grooming: ["store_supplies", "tools", "equipment", "cleaning_supplies", "furniture", "training", "inventory"],
  salon: ["store_supplies", "tools", "cleaning_supplies", "furniture", "training", "business_meals"],
  printing: ["printing_supplies", "office_equipment", "packaging_materials", "raw_materials"],
  studio: ["electronics", "equipment", "software", "office_equipment", "furniture"],
  tailoring: ["raw_materials", "tools", "packaging_materials", "training"],
  production: ["raw_materials", "equipment", "tools", "packaging_materials", "fuel"],
  professional: ["software", "professional_services", "office_equipment", "electronics", "business_meals"],
  logistics: ["fuel", "transport", "repairs", "insurance", "electronics"],
  clinic: ["store_supplies", "cleaning_supplies", "professional_services", "training", "office_equipment", "insurance"],
  repair: ["tools", "equipment", "store_supplies", "fuel", "raw_materials", "electronics"],
  car_wash: ["cleaning_supplies", "water", "equipment", "fuel"],
  water_refilling: ["water", "packaging_materials", "equipment"],
  hardware: ["inventory", "tools", "fuel"],
  online: ["inventory", "packaging_materials", "transport", "software", "electronics", "office_equipment"],
  clothing: ["inventory", "store_supplies", "packaging_materials", "electronics", "office_equipment"],
  electronics: ["inventory", "electronics", "tools"],
  appliances: ["inventory", "equipment", "tools", "fuel"],
  school_supplies: ["inventory", "office_supplies", "printing_supplies", "office_equipment"],
  pharmacy: ["inventory", "store_supplies", "licenses", "professional_services", "employee_benefits"],
};

export function starterCategoriesFor(type: string) {
  const { context, specialty } = businessUseOf(type);
  const first = specialty ? bySpecialty[specialty] ?? [] : [];
  const base = byBusiness[context].filter((key) => specialty !== "printing" || key !== "professional_services");
  const keys = new Set([...first, ...base, ...common]);
  const extras: TaxonomyKey[] = specialty === "tailoring" || specialty === "production"
    ? ["furniture", "business_meals", "insurance"]
    : context === "reseller"
    ? ["fuel", "employee_benefits", "insurance"]
    : ["training", "insurance", "employee_benefits", "business_taxes"];
  for (const extra of extras) {
    if (keys.size >= 20) break;
    keys.add(extra);
  }
  return [...keys].map((key) => {
    const entry = taxonomyEntry(key);
    if (context === "food" && key === "raw_materials") {
      return { key, name: "Ingredients", description: "Ingredients used to prepare food for sale." };
    }
    if (context === "food" && key === "fuel") {
      return { key, name: entry.name, description: "Cooking gas and fuel for business vehicles or equipment." };
    }
    return { key, name: entry.name, description: categoryDescription(entry) };
  });
}
