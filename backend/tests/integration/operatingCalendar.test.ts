import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { resolveOperatingCalendar } from "../../src/services/operatingCalendar.service";
import { prisma } from "../../src/config/prisma";
import { disconnectDb, makeOwnerWithProfile, resetDb, utcDay } from "../setup/testDb";
import { utcDateKey, utcDaysInMonth, utcIsoWeekday, utcStartOfMonth } from "../../src/lib/dates";

// Operating-calendar resolution against a real database: the weekly-schedule
// vs. per-date-override precedence, and the "no schedule configured yet" null.

let ctx: Awaited<ReturnType<typeof makeOwnerWithProfile>>;

beforeEach(async () => {
  await resetDb();
  ctx = await makeOwnerWithProfile(
    { availableFunds: 48500, expectedMonthlyExpenses: 125000, operatingDays: 25, largeExpenseThresholdPercent: 25 },
    ["Inventory"]
  );
});

afterAll(disconnectDb);

/** Closed-Sundays-only weekly schedule: weekdays 1-6 open, 7 (Sunday) closed. */
async function seedWeekdaysOnlySchedule(businessProfileId: number) {
  for (let weekday = 1; weekday <= 7; weekday++) {
    await prisma.businessOperatingDay.create({
      data: { businessProfileId, weekday, isOpen: weekday !== 7 },
    });
  }
}

describe("resolveOperatingCalendar — no schedule configured", () => {
  it("returns null when the profile has zero BusinessOperatingDay rows", async () => {
    const today = utcDay(0);
    const calendar = await resolveOperatingCalendar(ctx.profile.id, today, today);
    expect(calendar).toBeNull();
  });

});

describe("resolveOperatingCalendar — configured weekly schedule", () => {

  it("a defensive missing weekday row (partial schedule) resolves as closed, not open", async () => {
    // Only Monday is configured open; every other weekday has no row at all.
    // The CRUD layer is responsible for keeping all seven rows present once
    // setup completes — this asserts the resolver's defensive fallback for
    // the case where that invariant doesn't hold.
    await prisma.businessOperatingDay.create({
      data: { businessProfileId: ctx.profile.id, weekday: 1, isOpen: true },
    });
    const today = utcDay(0);
    const monthStart = utcStartOfMonth(today);
    const monthEnd = new Date(monthStart);
    monthEnd.setUTCDate(monthEnd.getUTCDate() + utcDaysInMonth(today) - 1);

    const calendar = await resolveOperatingCalendar(ctx.profile.id, monthStart, monthEnd);
    expect(calendar).not.toBeNull();
    for (const [key, isOpen] of calendar!) {
      const weekday = utcIsoWeekday(new Date(`${key}T00:00:00.000Z`));
      if (weekday === 1) expect(isOpen).toBe(true);
      else expect(isOpen).toBe(false);
    }
  });

  it("a holiday override takes precedence over an otherwise-open weekday", async () => {
    await seedWeekdaysOnlySchedule(ctx.profile.id); // Mon-Sat open
    const today = utcDay(0);
    // Find the next non-Sunday date (an otherwise-open day) to override closed.
    let holiday = new Date(today);
    while (utcIsoWeekday(holiday) === 7) holiday = new Date(holiday.getTime() + 86400000);

    await prisma.businessOperatingDayOverride.create({
      data: { businessProfileId: ctx.profile.id, date: holiday, type: "CLOSED", reason: "Test holiday" },
    });

    const calendar = await resolveOperatingCalendar(ctx.profile.id, holiday, holiday);
    expect(calendar!.get(utcDateKey(holiday))).toBe(false);
  });

  it("a special-opening override takes precedence over an otherwise-closed weekday", async () => {
    await seedWeekdaysOnlySchedule(ctx.profile.id); // Sunday closed
    const today = utcDay(0);
    let specialSunday = new Date(today);
    while (utcIsoWeekday(specialSunday) !== 7) specialSunday = new Date(specialSunday.getTime() + 86400000);

    await prisma.businessOperatingDayOverride.create({
      data: { businessProfileId: ctx.profile.id, date: specialSunday, type: "OPEN", reason: "Special sale" },
    });

    const calendar = await resolveOperatingCalendar(ctx.profile.id, specialSunday, specialSunday);
    expect(calendar!.get(utcDateKey(specialSunday))).toBe(true);
  });
});
