import { describe, expect, it } from "vitest";
import { recoveryTreatment } from "../../src/lib/recoveryTreatment";

describe("recovery cost treatment", () => {
  it.each([
    ["Equipment", "La Marzocco Linea Mini"],
    ["Kitchen Equipment", "New commercial oven"],
    ["Office Equipment", "Printer"],
    ["Furniture & Fixtures", "Shop counter"],
    ["Computers and Electronics", "Laptop purchase"],
    ["Tools and Machinery", "New industrial sewing machine"],
    ["Other", "Espresso machine"],
    ["Other", "Equipment purchase"],
    ["Equipment Purchases", "Breville Dual Boiler"],
    ["Capital Assets", "Laptop"],
    ["Other", "New espresso machine - not for resale"],
    ["Inventory", "Espresso machine for shop use"],
    ["Personal Bills", "Electricity"],
    ["Owner Withdrawals", "December"],
    ["Other", "Owner’s cash withdrawal"],
    ["Other", "Owner draw"],
    ["Other", "Owner's drawings"],
    ["Other", "Personal withdrawal"],
    ["Other", "Transfer to personal account"],
    ["Other", "Withdrawal for personal use"],
    ["Other Financial Expenses", "Loan principal repayment"],
    ["Loan Principal", "December installment"],
    ["Other", "Principal payment on bank loan"],
  ])("excludes %s / %s from monthly operating costs", (category, description) => {
    expect(recoveryTreatment(category, description)).toBe("excluded");
  });

  it.each([
    ["Equipment", "Espresso machine repairs"],
    ["Equipment", "Monthly equipment rental"],
    ["Equipment rental", "Espresso machine"],
    ["Equipment", "Lease payment on a copier"],
    ["Equipment", "Espresso machine cleaning tablets"],
    ["Equipment", "Equipment service charge"],
    ["Office Equipment", "Printer cartridges"],
    ["Equipment", "Monthly depreciation on cash register"],
    ["Equipment", "Coffee machine for shop use - repair fee"],
    ["Kitchen Equipment", "Maintenance for new oven"],
    ["Office Equipment", "Printer ink"],
    ["Equipment", "Spare parts"],
    ["Furniture", "Depreciation"],
    ["Equipment", "Espresso machines for resale"],
    ["Inventory / Stock", "Espresso machine"],
    ["Repairs & Maintenance", "Espresso machine"],
    ["Interest Expenses", "Bank loan interest"],
    ["Loan Interest", "December"],
    ["Bank Fees", "Cash withdrawal fee"],
    ["Bank Fees", "Owner withdrawal fee"],
    ["Salaries", "Owner salary"],
    ["Rent", "Three months advance rent"],
    ["Inventory", "Bulk coffee beans"],
    ["Raw Materials", "One month of coffee beans"],
    ["Packaging", "Cups for takeaway"],
    ["Supplies", "Household bleach for store use"],
  ])("keeps %s / %s as an operating expense", (category, description) => {
    expect(recoveryTreatment(category, description)).toBe("operating");
  });

  it.each([
    ["Inventory", "Coffee beans for 3 months"],
    ["Raw Materials", "Multi-month order of flour"],
    ["Packaging", "Two-month supply of cups"],
    ["Misc", "Stock for the next 12 months"],
    ["Stock", "Restock for next quarter"],
  ])("flags %s / %s without assuming the monthly allocation", (category, description) => {
    expect(recoveryTreatment(category, description)).toBe("bulk");
  });

  it.each([
    ["Other", "Loan repayment"],
    ["Other Financial Expenses", "Loan principal and interest"],
    ["Tools", "Hardware"],
    ["Uncategorized", "Receipt 123"],
    ["Other", "Cash withdrawal"],
    ["Other Financial Expenses", "Equipment installment"],
    ["Other", "Equipment"],
  ])("requests review for ambiguous %s / %s", (category, description) => {
    expect(recoveryTreatment(category, description)).toBe("review");
  });
});
