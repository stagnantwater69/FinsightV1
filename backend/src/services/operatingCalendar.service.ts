// Operating-calendar resolution: turns the weekly schedule and date overrides
// into a per-date open/closed map. Read-only; schedule CRUD lives in
// businessOperatingSchedule.service.ts. Ask FinSight's completeness check uses
// it so a closed day is never reported as "no sales recorded".
//
// A business profile with zero BusinessOperatingDay rows has no schedule
// configured yet; callers treat every day as open for that profile.

import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { utcAddDays, utcDateKey, utcIsoWeekday } from "../lib/dates";

/**
 * Resolves open/closed state for every calendar date in `[rangeStart, rangeEnd]`
 * (inclusive, both UTC-midnight-encoded date-only boundaries).
 *
 * Returns `null` when the profile has NO `BusinessOperatingDay` rows at all —
 * "no schedule configured yet" — so callers know to fall back to
 * "every day open" rather than reading absence-of-weekday-row as "closed."
 *
 * Precedence per §9.2: a date override, when present, always wins over the
 * weekly schedule. A weekday with no row in the (non-empty) weekly schedule
 * is treated as closed defensively — this should not happen once schedule
 * setup is complete (the CRUD layer is responsible for keeping all seven
 * weekdays present), but resolving it as "closed" rather than crashing or
 * assuming "open" is the safe default here.
 *
 * Both the schedule and the overrides are loaded with exactly one bounded
 * query each — never per-day — per plan §15.1.
 */
export async function resolveOperatingCalendar(
  businessProfileId: number,
  rangeStart: Date,
  rangeEnd: Date,
  db: Pick<Prisma.TransactionClient, "businessOperatingDay" | "businessOperatingDayOverride"> = prisma,
): Promise<Map<string, boolean> | null> {
  const scheduleRows = await db.businessOperatingDay.findMany({
    where: { businessProfileId },
    select: { weekday: true, isOpen: true },
  });
  if (scheduleRows.length === 0) return null;

  const scheduleByWeekday = new Map<number, boolean>();
  for (const row of scheduleRows) scheduleByWeekday.set(row.weekday, row.isOpen);

  const overrideRows = await db.businessOperatingDayOverride.findMany({
    where: { businessProfileId, date: { gte: rangeStart, lte: rangeEnd } },
    select: { date: true, type: true },
  });
  const overrideByDateKey = new Map<string, boolean>();
  for (const row of overrideRows) {
    overrideByDateKey.set(utcDateKey(row.date), row.type === "OPEN");
  }

  const calendar = new Map<string, boolean>();
  for (let d = new Date(rangeStart); d <= rangeEnd; d = utcAddDays(d, 1)) {
    const key = utcDateKey(d);
    const override = overrideByDateKey.get(key);
    if (override !== undefined) {
      calendar.set(key, override);
      continue;
    }
    // Defensive default: a weekday absent from a *configured* (non-empty)
    // schedule is closed, never open — see doc comment above.
    calendar.set(key, scheduleByWeekday.get(utcIsoWeekday(d)) ?? false);
  }
  return calendar;
}
