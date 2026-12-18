import { expect, it } from "vitest";
import { usageWarning } from "./planLimit";

it("warns from 80% and marks exhausted or downgraded allowances", () => {
  expect(usageWarning(27, 35)).toBeNull();
  expect(usageWarning(28, 35)).toBe("Almost at limit");
  expect(usageWarning(34, 35)).toBe("Almost at limit");
  expect(usageWarning(35, 35)).toBe("Limit reached");
  expect(usageWarning(35, 10)).toBe("Limit reached");
});
