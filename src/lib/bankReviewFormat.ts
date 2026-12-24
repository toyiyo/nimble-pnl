import { format, parseISO } from 'date-fns';

/** Shows a YYYY-MM-DD value. parseISO keeps the day in each time zone. */
export function formatDateOnly(day: string): string {
  return format(parseISO(day), 'MMM d, yyyy');
}
