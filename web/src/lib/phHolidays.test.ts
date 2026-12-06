import { describe, expect, it } from "vitest";
import { easter, holidaysOn } from "./phHolidays";

const names = (date: string) => holidaysOn(date).map((h) => h.name);

describe("Philippine holidays", () => {
  it("matches Proclamation 1006 for 2026, including the separately proclaimed Eids", () => {
    expect(names("2026-12-25")).toEqual(["Christmas Day"]);
    expect(names("2026-04-02")).toEqual(["Maundy Thursday"]);
    expect(names("2026-08-31")).toEqual(["National Heroes Day"]);
    expect(names("2026-02-17")).toEqual(["Chinese New Year"]);
    expect(names("2026-03-20")).toEqual(["Eid'l Fitr"]);
    expect(names("2026-05-27")).toEqual(["Eid'l Adha"]);
    expect(holidaysOn("2026-02-25")[0]?.kind).toBe("special-working");
    expect(holidaysOn("2026-12-08")[0]).toEqual({ name: "Feast of the Immaculate Conception", kind: "special", proclaimed: true });
    expect(names("2026-12-26")).toEqual([]);
  });

  it("matches Proclamation 1427 for 2027", () => {
    expect(names("2027-03-26")).toEqual(["Good Friday"]);
    expect(names("2027-08-30")).toEqual(["National Heroes Day"]);
    expect(names("2027-02-06")).toEqual(["Chinese New Year"]);
  });

  it("falls back to the usual, unconfirmed dates for a year with no proclamation", () => {
    expect(easter(2028)).toBe("04-16");
    expect(easter(2025)).toBe("04-20");
    expect(holidaysOn("2028-04-14")).toEqual([{ name: "Good Friday", kind: "regular", proclaimed: false }]);
    expect(names("2028-08-28")).toEqual(["National Heroes Day"]);
    expect(names("2028-12-25")).toEqual(["Christmas Day"]);
  });
});
