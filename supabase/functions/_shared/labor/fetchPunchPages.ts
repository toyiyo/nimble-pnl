import { SUPABASE_MAX_ROWS, asPagedRows, fetchAllRows } from './fetchAllRows.ts';
import type { LaborTimePunch } from './types.ts';

/** PostgREST returns at most this many rows for one request (max_rows). */
export const PUNCH_PAGE_SIZE = SUPABASE_MAX_ROWS;
/** A stop for a runaway read: 200 pages is 200,000 punches. */
const MAX_PUNCH_PAGES = 200;

/**
 * Read every punch of the restaurant in the window, one page at a time.
 * One request stops at max_rows without an error, even with a larger
 * limit(). That drops the last punches of the range.
 */
export async function fetchPunchPages(
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any, // supabase-js client; its generic type differs between the Deno and Vitest builds
  restaurantId: string,
  startIso: string,
  endIso: string,
): Promise<LaborTimePunch[]> {
  let result;
  try {
    result = await fetchAllRows<LaborTimePunch>(
      (from, to) =>
        asPagedRows<LaborTimePunch>(
          supabase
            .from('time_punches')
            .select('id, employee_id, restaurant_id, punch_time, punch_type')
            .eq('restaurant_id', restaurantId)
            .gte('punch_time', startIso)
            .lte('punch_time', endIso)
            .order('punch_time', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        ),
      { pageSize: PUNCH_PAGE_SIZE, maxPages: MAX_PUNCH_PAGES },
    );
  } catch (error) {
    const message = (error as { message?: string } | null)?.message ?? String(error);
    throw new Error(`Failed to fetch time punches: ${message}`);
  }
  if (result.capped) {
    throw new Error('Failed to fetch time punches: the range has too many punches. Use a shorter period.');
  }
  return result.rows;
}
