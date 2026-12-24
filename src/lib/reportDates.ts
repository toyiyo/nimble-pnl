import { addMonths, endOfMonth, format, startOfMonth } from 'date-fns';
import { toZonedTime } from 'date-fns-tz';

import { toDateOnlyString } from '@/lib/dateOnly';

/**
 * The calendar day of a date from the date picker, as YYYY-MM-DD.
 * Do not use toISOString(): it moves an evening in the Americas to the next day.
 */
export function toReportDate(date: Date): string {
  return toDateOnlyString(date);
}

/** A full month in the restaurant time zone. monthOffset -1 is the last month. */
export function monthRange(timezone: string, monthOffset = 0, now: Date = new Date()): { from: Date; to: Date } {
  const month = addMonths(startOfMonth(toZonedTime(now, timezone)), monthOffset);
  return { from: month, to: endOfMonth(month) };
}

const DAY = 'MMM d, yyyy';

/** The subtitle of a statement. A balance is as of the end date. */
export function periodLabel(dateFrom: Date, dateTo: Date, balance?: boolean): string {
  return balance ? `As of ${format(dateTo, DAY)}` : `${format(dateFrom, DAY)} to ${format(dateTo, DAY)}`;
}
