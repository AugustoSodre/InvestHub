/**
 * Today's calendar day in a time zone, as YYYY-MM-DD. Late in the evening in
 * São Paulo it is already tomorrow in UTC, so `toISOString()` would be wrong.
 */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/**
 * The last Monday-to-Friday before a YYYY-MM-DD calendar day. Ignores holidays:
 * the B3 business-day calendar comes with the fixed-income slice (S10).
 */
export function previousWeekday(date: string): string {
  // Noon UTC keeps the arithmetic clear of any time-zone edge.
  const day = new Date(`${date}T12:00:00Z`);
  do {
    day.setUTCDate(day.getUTCDate() - 1);
  } while (day.getUTCDay() === 0 || day.getUTCDay() === 6);
  return day.toISOString().slice(0, 10);
}
