/**
 * Philippine holidays for the payment calendar.
 *
 * Proclaimed years come from the yearly Malacañang proclamations, plus the
 * separate ones that fix the Eid dates:
 *   2025 — Proclamation 727 (+ 729 Iglesia ni Cristo day; Eid'l Fitr Apr 1, Eid'l Adha Jun 6)
 *   2026 — Proclamation 1006 (+ 1189 Eid'l Fitr Mar 20, 1264 Eid'l Adha May 27)
 *   2027 — Proclamation 1427 (Eid dates not yet proclaimed as of 2026-12)
 *
 * Any other year falls back to the dates that are fixed by law or by rule
 * (Easter, the last Monday of August) and is marked `proclaimed: false`,
 * because the President can move or add days. Lunar holidays (Chinese New
 * Year, the Eids) are only shown once proclaimed.
 *
 * Add the next year's list here when its proclamation comes out (usually
 * August–October of the year before).
 */

export type HolidayKind = "regular" | "special" | "special-working";

export interface PhHoliday {
  name: string;
  kind: HolidayKind;
  /** False for a year with no proclamation yet: the usual date, not a confirmed one. */
  proclaimed: boolean;
}

export const HOLIDAY_KIND_LABEL: Record<HolidayKind, string> = {
  regular: "Regular holiday",
  special: "Special non-working day",
  "special-working": "Special working day",
};

type Entry = [monthDay: string, name: string, kind: HolidayKind];

/** Same every year by law; the President may still move some of them. */
const FIXED: Entry[] = [
  ["01-01", "New Year's Day", "regular"],
  ["04-09", "Araw ng Kagitingan", "regular"],
  ["05-01", "Labor Day", "regular"],
  ["06-12", "Independence Day", "regular"],
  ["08-21", "Ninoy Aquino Day", "special"],
  ["11-01", "All Saints' Day", "special"],
  ["11-30", "Bonifacio Day", "regular"],
  ["12-08", "Feast of the Immaculate Conception", "special"],
  ["12-25", "Christmas Day", "regular"],
  ["12-30", "Rizal Day", "regular"],
  ["12-31", "Last Day of the Year", "special"],
];

/** Each proclaimed year in full, as proclaimed. */
const PROCLAIMED: Record<number, Entry[]> = {
  2025: [
    ...FIXED,
    ["01-29", "Chinese New Year", "special"],
    ["04-01", "Eid'l Fitr", "regular"],
    ["04-17", "Maundy Thursday", "regular"],
    ["04-18", "Good Friday", "regular"],
    ["04-19", "Black Saturday", "special"],
    ["06-06", "Eid'l Adha", "regular"],
    ["07-27", "Iglesia ni Cristo Founding Anniversary", "special"],
    ["08-25", "National Heroes Day", "regular"],
    ["10-31", "All Saints' Day Eve", "special"],
    ["12-24", "Christmas Eve", "special"],
  ],
  2026: [
    ...FIXED,
    ["02-17", "Chinese New Year", "special"],
    ["02-25", "EDSA People Power Revolution Anniversary", "special-working"],
    ["03-20", "Eid'l Fitr", "regular"],
    ["04-02", "Maundy Thursday", "regular"],
    ["04-03", "Good Friday", "regular"],
    ["04-04", "Black Saturday", "special"],
    ["05-27", "Eid'l Adha", "regular"],
    ["08-31", "National Heroes Day", "regular"],
    ["11-02", "All Souls' Day", "special"],
    ["12-24", "Christmas Eve", "special"],
  ],
  2027: [
    ...FIXED,
    ["02-06", "Chinese New Year", "special"],
    ["02-25", "EDSA People Power Revolution Anniversary", "special-working"],
    ["03-25", "Maundy Thursday", "regular"],
    ["03-26", "Good Friday", "regular"],
    ["03-27", "Black Saturday", "special"],
    ["08-30", "National Heroes Day", "regular"],
    ["11-02", "All Souls' Day", "special"],
    ["12-24", "Christmas Eve", "special"],
  ],
};

const pad = (n: number) => String(n).padStart(2, "0");

/** Easter Sunday (Gregorian), as "MM-DD" — the anonymous Gregorian algorithm. */
export function easter(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${pad(month)}-${pad(day)}`;
}

function shift(year: number, monthDay: string, days: number): string {
  const t = Date.UTC(year, Number(monthDay.slice(0, 2)) - 1, Number(monthDay.slice(3)) + days);
  return new Date(t).toISOString().slice(5, 10);
}

/** The last Monday of August (National Heroes Day). */
function lastMondayOfAugust(year: number): string {
  const lastDay = new Date(Date.UTC(year, 7, 31));
  return `08-${pad(31 - ((lastDay.getUTCDay() + 6) % 7))}`;
}

function usualYear(year: number): Entry[] {
  const e = easter(year);
  return [
    ...FIXED,
    [shift(year, e, -3), "Maundy Thursday", "regular"],
    [shift(year, e, -2), "Good Friday", "regular"],
    [shift(year, e, -1), "Black Saturday", "special"],
    [lastMondayOfAugust(year), "National Heroes Day", "regular"],
    ["11-02", "All Souls' Day", "special"],
    ["12-24", "Christmas Eve", "special"],
  ];
}

const cache = new Map<number, Map<string, PhHoliday[]>>();

function yearTable(year: number): Map<string, PhHoliday[]> {
  let table = cache.get(year);
  if (table) return table;
  const proclaimed = year in PROCLAIMED;
  table = new Map();
  for (const [monthDay, name, kind] of proclaimed ? PROCLAIMED[year]! : usualYear(year)) {
    const key = `${year}-${monthDay}`;
    table.set(key, [...(table.get(key) ?? []), { name, kind, proclaimed }]);
  }
  cache.set(year, table);
  return table;
}

/** The Philippine holidays on a "YYYY-MM-DD" date (usually none, sometimes one). */
export function holidaysOn(date: string): PhHoliday[] {
  const year = Number(date.slice(0, 4));
  if (!Number.isInteger(year)) return [];
  return yearTable(year).get(date.slice(0, 10)) ?? [];
}
