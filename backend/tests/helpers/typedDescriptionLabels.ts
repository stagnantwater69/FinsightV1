/**
 * Descriptions an owner types into Add Expense or Spending Impact, with the
 * category from that business's own list each should be suggested as.
 *
 * WHAT THIS IS AND IS NOT. Drafted by Claude and labelled again, blind, by
 * GPT on 2026-12-06; the two agreed on every case, which says the set leans
 * easy. Nothing here was typed by a real owner, so rates from it are a
 * regression gate, not evidence of accuracy in use.
 *
 * `null` means no suggestion should be made: personal, too vague, or the
 * business has no category for it.
 *
 * Vocabulary may be tuned against TUNING. HELD_OUT was split off before any
 * change it measures and must never be used to pick words.
 */
export const PROFILES = {
  store: { businessType: "Sari-sari store", categories: ["Inventory", "Utilities", "Rent", "Transportation", "Store Supplies", "Repairs & Maintenance", "Permits & Taxes", "Salaries"] },
  food: { businessType: "Food business", categories: ["Ingredients", "Gas & Fuel", "Utilities", "Rent", "Kitchen Equipment", "Packaging", "Staff Wages", "Marketing"] },
  salon: { businessType: "Services", categories: ["Supplies", "Rent", "Utilities", "Professional Fees", "Internet & Phone", "Advertising", "Equipment", "Training"] },
} as const;

export type ProfileKey = keyof typeof PROFILES;
export type LabelledDescription = [profile: ProfileKey, description: string, vendor: string | null, expected: string | null];

export const TUNING: LabelledDescription[] = [
  ["store", "Restock Coke at Lucky Me", "Puregold", "Inventory"],
  ["store", "Upa sa pwesto", null, "Rent"],
  ["store", "Plastic labo at supot", null, "Store Supplies"],
  ["store", "Barangay clearance renewal", null, "Permits & Taxes"],
  ["store", "Maynilad water bill", null, "Utilities"],
  ["store", "Mayor's permit", null, "Permits & Taxes"],
  ["store", "Bigas 2 sako for resale", null, "Inventory"],
  ["store", "Birthday ng anak", null, null],
  ["store", "Cigarettes 2 rim", null, "Inventory"],
  ["store", "Jeep fare to Divisoria", null, "Transportation"],
  ["store", "Bayad sa kuryente", null, "Utilities"],
  ["food", "Pork liempo 5kg", null, "Ingredients"],
  ["food", "Bayad kuryente at tubig", null, "Utilities"],
  ["food", "New rice cooker", null, "Kitchen Equipment"],
  ["food", "Tarpaulin menu", null, "Marketing"],
  ["food", "Gulay sa palengke", null, "Ingredients"],
  ["food", "Facebook boost", null, "Marketing"],
  ["food", "Paper bags for take-out", null, "Packaging"],
  ["food", "Toyo suka patis", null, "Ingredients"],
  ["food", "Netflix", null, null],
  ["food", "Chest freezer 2nd hand", null, "Kitchen Equipment"],
  ["food", "Sibuyas bawang kamatis", null, "Ingredients"],
  ["salon", "Shampoo and hair color stocks", null, "Supplies"],
  ["salon", "Globe postpaid", null, "Internet & Phone"],
  ["salon", "Office space rental Dec", null, "Rent"],
  ["salon", "Professional hair dryer", null, "Equipment"],
  ["salon", "Seminar sa hair rebonding", null, "Training"],
  ["salon", "Bond paper and ink", null, "Supplies"],
  ["salon", "Smart load 300", null, "Internet & Phone"],
  ["salon", "Water bill", null, "Utilities"],
  ["salon", "Salon chair", null, "Equipment"],
  ["salon", "Groceries for home", null, null],
  ["salon", "Tarp for promo", null, "Advertising"],
];

export const HELD_OUT: LabelledDescription[] = [
  ["store", "Meralco bill October", null, "Utilities"],
  ["store", "Tricycle papuntang palengke", null, "Transportation"],
  ["store", "Paayos ng freezer", null, "Repairs & Maintenance"],
  ["store", "Sweldo ni Ate Joy", null, "Salaries"],
  ["store", "Load paninda 500", null, "Inventory"],
  ["store", "Gas sa motor pang-deliver", null, "Transportation"],
  ["store", "Pintura sa tindahan", null, "Repairs & Maintenance"],
  ["store", "Misc", null, null],
  ["store", "BIR percentage tax Q3", null, "Permits & Taxes"],
  ["store", "Electric fan for the store", null, null],
  ["store", "13th month ni Joy", null, "Salaries"],
  ["food", "LPG refill 11kg", null, "Gas & Fuel"],
  ["food", "Styro and plastic spoon", null, "Packaging"],
  ["food", "Sweldo ng cook", null, "Staff Wages"],
  ["food", "Monthly rent ng karinderya", null, "Rent"],
  ["food", "Cooking oil 1 gallon", null, "Ingredients"],
  ["food", "Kawali at sandok", null, "Kitchen Equipment"],
  ["food", "Uling", null, "Gas & Fuel"],
  ["food", "Allowance ng helper", null, "Staff Wages"],
  ["food", "Sanitary permit", null, null],
  ["food", "Flyers printing", null, "Marketing"],
  ["food", "Load para sa GCash", null, null],
  ["salon", "PLDT fiber", null, "Internet & Phone"],
  ["salon", "Accountant fee for ITR", null, "Professional Fees"],
  ["salon", "Electric bill", null, "Utilities"],
  ["salon", "Facebook ads", null, "Advertising"],
  ["salon", "Notarial fee", null, "Professional Fees"],
  ["salon", "Laptop for bookings", null, "Equipment"],
  ["salon", "Calling cards printing", null, "Advertising"],
  ["salon", "Lawyer consultation", null, "Professional Fees"],
  ["salon", "TESDA training fee", null, "Training"],
  ["salon", "Cotton, gloves, alcohol", null, "Supplies"],
  ["salon", "Payment to Juan", null, null],
];
