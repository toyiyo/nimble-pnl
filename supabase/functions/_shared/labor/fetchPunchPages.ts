import { SUPABASE_MAX_ROWS, fetchAllRowsKeyset } from './fetchAllRows.ts';
import { keysetPage, type LoaderQuery } from './loaderQuery.ts';
import type { LaborTimePunch } from './types.ts';

/** PostgREST returns at most this many rows for one request (max_rows). */
export const PUNCH_PAGE_SIZE = SUPABASE_MAX_ROWS;
/** A stop for a runaway read: 200 pages is 200,000 punches. */
const MAX_PUNCH_PAGES = 200;

/**
 * Read every punch of the restaurant in the window, one page at a time.
 * One request stops at max_rows without an error, even with a larger
 * limit(). That drops the last punches of the range.
 *
 * The pages use keyset paging on (punch_time, id). Offset paging can skip or
 * repeat a punch when a clock-in is written between two pages. The result is
 * sorted by (punch_time, id).
 *
 * `options.employeeIds` limits the read to these employees. The ids go in the
 * URL, so the caller keeps the list short (about 100 ids).
 */
export async function fetchPunchPages(
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any, // supabase-js client; its generic type differs between the Deno and Vitest builds
  restaurantId: string,
  startIso: string,
  endIso: string,
  options: { employeeIds?: readonly string[] } = {},
): Promise<LaborTimePunch[]> {
  const { employeeIds } = options;
  let result;
  try {
    result = await fetchAllRowsKeyset<LaborTimePunch, 'punch_time'>(
      (after, pageSize) => {
        let query = (supabase.from('time_punches') as LoaderQuery)
          .select('id, employee_id, restaurant_id, punch_time, punch_type')
          .eq('restaurant_id', restaurantId);
        if (employeeIds) query = query.in('employee_id', [...employeeIds]);
        return keysetPage<LaborTimePunch>(
          query.gte('punch_time', startIso).lte('punch_time', endIso),
          'punch_time',
          after,
          pageSize,
        );
      },
      'punch_time',
      { pageSize: PUNCH_PAGE_SIZE, maxPages: MAX_PUNCH_PAGES },
    );
  } catch (error) {
    const message = (error as { message?: string } | null)?.message ?? String(error);
    throw new Error(`Failed to fetch time punches: ${message}`);
  }
  if (result.capped) {
    throw new Error('Failed to fetch time punches: the range has too many punches. Use a shorter period.');
  }
  // A punch whose time changed between two pages is read two times; the
  // helper keeps the last copy. Sort again, so the order is stable.
  return result.rows.sort(
    (a, b) => a.punch_time.localeCompare(b.punch_time) || a.id.localeCompare(b.id),
  );
}
