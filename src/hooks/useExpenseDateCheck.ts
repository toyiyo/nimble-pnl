import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { safeTz, toBusinessDay } from '@/lib/restaurantClock';
import {
  checkExpenseDate,
  type ExpenseDateCheck,
} from '../../supabase/functions/_shared/invoiceDateCheck';

/**
 * Check an expense date (YYYY-MM-DD) against today in the restaurant time zone.
 * The UTC day is not correct here: near midnight it can differ from the restaurant day.
 */
export function useExpenseDateCheck(date: string): ExpenseDateCheck {
  const { selectedRestaurant } = useRestaurantContext();
  const tz = safeTz(selectedRestaurant?.restaurant?.timezone);
  const today = toBusinessDay(new Date(), tz);
  return checkExpenseDate(date, today);
}
