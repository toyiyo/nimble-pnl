import { useCallback } from 'react';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { safeTz, toBusinessDay } from '@/lib/restaurantClock';
import { checkExpenseDate, type ExpenseDateCheck } from '@/lib/invoiceDateCheck';

/**
 * Give a function that checks an expense date (YYYY-MM-DD) against today in
 * the restaurant time zone. Each call reads the clock again, so a save after
 * local midnight uses the new day.
 */
export function useExpenseDateChecker(): (date: string) => ExpenseDateCheck {
  const { selectedRestaurant } = useRestaurantContext();
  const tz = safeTz(selectedRestaurant?.restaurant?.timezone);
  return useCallback((date: string) => checkExpenseDate(date, toBusinessDay(new Date(), tz)), [tz]);
}

/**
 * Check an expense date (YYYY-MM-DD) against today in the restaurant time zone.
 * The UTC day is not correct here: near midnight it can differ from the restaurant day.
 */
export function useExpenseDateCheck(date: string): ExpenseDateCheck {
  return useExpenseDateChecker()(date);
}
