import { existsSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { holidaysOn } from "../src/lib/phHolidays";

// The list is copied into each client (no shared build), so the copies are run against each other.
const WEB_HOLIDAYS = join(__dirname, "..", "..", "web", "src", "lib", "phHolidays.ts");

describe("Philippine holidays match web", () => {
  it("marks the same days, 2025 through 2028", async () => {
    if (!existsSync(WEB_HOLIDAYS)) return;
    const web = await import(WEB_HOLIDAYS);
    for (let t = Date.UTC(2025, 0, 1); t <= Date.UTC(2028, 11, 31); t += 86_400_000) {
      const day = new Date(t).toISOString().slice(0, 10);
      expect(holidaysOn(day), day).toEqual(web.holidaysOn(day));
    }
  });

  it("finds a regular holiday and leaves an ordinary day empty", () => {
    expect(holidaysOn("2026-12-25")).toEqual([{ name: "Christmas Day", kind: "regular", proclaimed: true }]);
    expect(holidaysOn("2026-12-26")).toEqual([]);
  });
});
