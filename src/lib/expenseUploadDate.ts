import { addYears, isValid, parseISO, subYears } from 'date-fns';

import { toBusinessDay } from '@/lib/restaurantClock';
import { toDateOnlyString } from '@/lib/dateOnly';

/**
 * True when an expense date (YYYY-MM-DD) is more than one year from the day
 * of the upload. The match suggestions use the date, so an expense with a
 * wrong year never gets a suggestion.
 */
export function isExpenseDateFarFromUpload(
  expenseDate: string | null | undefined,
  uploadedAt: string | null | undefined,
  timezone: string,
): boolean {
  if (!expenseDate || !uploadedAt) return false;
  const uploaded = new Date(uploadedAt);
  if (!isValid(parseISO(expenseDate)) || !isValid(uploaded)) return false;

  const uploadDay = parseISO(toBusinessDay(uploaded, timezone));
  const day = expenseDate.slice(0, 10);
  // ISO dates sort in date order, so a string comparison is correct.
  return day < toDateOnlyString(subYears(uploadDay, 1)) || day > toDateOnlyString(addYears(uploadDay, 1));
}
