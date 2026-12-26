/**
 * The labor window of a restaurant-day range. Labor and sales use the same
 * restaurant days. Pure, with no Deno imports, so Vitest can import it.
 */
import { restaurantDayBounds } from '../restaurantDate.ts';
import { dayTokens } from './dateOnly.ts';
import { lookaheadPunchFetchRange } from './punchWindow.ts';

export interface RestaurantLaborWindow {
  /** The time_punches filter start: the first instant of the first day. */
  fetchStart: Date;
  /**
   * The time_punches filter end. It adds the overnight look-ahead, so a
   * shift that ends after midnight on the last day still pairs whole.
   */
  fetchEnd: Date;
  /** The first instant of the first restaurant day. */
  windowStart: Date;
  /** The last instant of the last restaurant day. */
  windowEnd: Date;
  /** Day tokens (local midnight fields) for the engine day list. */
  dayStart: Date;
  dayEnd: Date;
}

export function restaurantLaborWindow(startDay: string, endDay: string, timeZone: string): RestaurantLaborWindow {
  const bounds = restaurantDayBounds(startDay, endDay, timeZone);
  const { fetchStart, fetchEnd } = lookaheadPunchFetchRange(bounds.start, bounds.end);
  const { dayStart, dayEnd } = dayTokens(startDay, endDay);
  return { fetchStart, fetchEnd, windowStart: bounds.start, windowEnd: bounds.end, dayStart, dayEnd };
}
