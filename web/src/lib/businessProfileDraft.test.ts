import { describe, expect, it } from "vitest";
import {
  EMPTY_DRAFT,
  draftFromProfile,
  matchBusinessType,
  toBusinessProfileDetails,
  toNewBusinessProfileInput,
  validateSetupDetails,
} from "./businessProfileDraft";
import { DEFAULT_THRESHOLD_PERCENT } from "./largeExpenseThreshold";
import type { BusinessProfileInput } from "./types";

const base = { ...EMPTY_DRAFT, name: "Store", type: "Services" };
const saved: BusinessProfileInput = {
  name: "Store", type: "Services", availableFunds: 500, expectedMonthlyExpenses: 40_000, operatingDays: 26, largeExpenseThresholdPercent: 12.5,
};

describe("business profile draft", () => {
  it("adds compatible financial defaults for the simplified onboarding flow", () => {
    expect(validateSetupDetails(base)).toEqual({});
    expect(toNewBusinessProfileInput(toBusinessProfileDetails(base))).toEqual({
      name: "Store",
      type: "Services",
      operatingDays: 26,
      availableFunds: 0,
      expectedMonthlyExpenses: null,
      largeExpenseThresholdPercent: DEFAULT_THRESHOLD_PERCENT,
    });
  });

  it("extracts setup details from a draft without copying financial values", () => {
    const draft = draftFromProfile(saved);
    const edited = { ...draft, name: " Store name ", operatingDays: "24" };
    expect(toBusinessProfileDetails(edited)).toEqual({ name: "Store name", type: "Services", operatingDays: 24 });
  });

  it.each(["", "0", "1.5", "32"])("rejects %j as an operating-days count", (operatingDays) => {
    expect(validateSetupDetails({ ...base, operatingDays }).operatingDays).toBe("Enter a number between 1 and 31.");
  });
});

describe("business type matching", () => {
  it("recognises a listed type regardless of casing or padding", () => {
    expect(matchBusinessType("Food Business")).toBe("Food business");
    expect(matchBusinessType("  SARI-SARI STORE ")).toBe("Sari-sari store");
    expect(matchBusinessType("services")).toBe("Services");
  });

  it("leaves a genuinely custom type as custom", () => {
    expect(matchBusinessType("Tire shop")).toBeNull();
    expect(matchBusinessType("")).toBeNull();
  });

  it("does not alter the stored value", () => {
    const draft = draftFromProfile({ ...saved, type: "Food Business" });
    expect(draft.type).toBe("Food Business");
    expect(toBusinessProfileDetails(draft).type).toBe("Food Business");
  });
});
