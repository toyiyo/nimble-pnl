/**
 * get_tip_summary: `eligible_with_hours_not_in_pool`.
 *
 * One row per employee and split day where the employee shares in tips, has
 * hours on that restaurant-local day, gets no share (or a $0 share), and has
 * no exclusion reason on the split. It uses the same participant rule as the
 * web Tips page (labor/tipParticipants.ts).
 */
import { asPagedRows, fetchAllRows } from './labor/fetchAllRows.ts';
import { parseWorkPeriods } from './labor/payrollCalculations.ts';
import { toBusinessDay } from './labor/restaurantClock.ts';
import { isTipEligible, missingTipParticipants, type TipParticipantEmployee } from './labor/tipParticipants.ts';
import { fetchPunchPages } from './labor/fetchPunchPages.ts';
import { lookaheadPunchFetchRange } from './labor/punchWindow.ts';
import type { LaborTimePunch } from './labor/types.ts';
import { restaurantDayBounds } from './restaurantDate.ts';

export { PUNCH_PAGE_SIZE } from './labor/fetchPunchPages.ts';

/**
 * The longest split range (first to last split day, both included) that the
 * gap check reads. A longer range is skipped with a note. 62 days holds two
 * full months, so the week, month and most custom periods are checked. The
 * punch read of a longer range can take many sequential pages and run past
 * the edge function time limit.
 */
export const MAX_GAP_CHECK_DAYS = 62;

/**
 * The most ids in one `.in()` filter. The ids go in the request URL, and a
 * UUID adds about 37 bytes. 100 ids keep the URL near 4 KB, below the usual
 * 8 KB gateway limit.
 */
export const EXCLUSION_ID_CHUNK = 100;

/** The gap check did not run because the split range is too long. */
export class TipPoolGapRangeTooLongError extends Error {
  constructor(days: number) {
    super(
      `The check for tip-eligible employees with hours and no share was skipped: ` +
        `the splits cover ${days} days, and the limit is ${MAX_GAP_CHECK_DAYS} days. Use a shorter period.`,
    );
    this.name = 'TipPoolGapRangeTooLongError';
  }
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Calendar days from the first to the last date, both included. */
function daySpan(first: string, last: string): number {
  const ms = Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`);
  return Math.round(ms / 86_400_000) + 1;
}

export interface TipPoolGapSplit {
  id: string;
  split_date: string;
  items?: Array<{ employee_id: string; amount: number }> | null;
}

export interface TipPoolGapRow {
  employee_id: string;
  name: string;
  date: string;
  hours: number;
}

/** Hours by employee, then by the restaurant day of each shift's clock-in. */
export function hoursByEmployeeDay(
  punches: LaborTimePunch[],
  timeZone: string,
): Record<string, Record<string, number>> {
  const byEmployee = new Map<string, LaborTimePunch[]>();
  for (const punch of punches) {
    const list = byEmployee.get(punch.employee_id) ?? [];
    list.push(punch);
    byEmployee.set(punch.employee_id, list);
  }

  const out: Record<string, Record<string, number>> = {};
  for (const [employeeId, list] of byEmployee) {
    const { periods } = parseWorkPeriods(list, timeZone);
    for (const period of periods) {
      if (period.isBreak) continue;
      const day = toBusinessDay(period.clockIn ?? period.startTime, timeZone);
      out[employeeId] ??= {};
      out[employeeId][day] = (out[employeeId][day] ?? 0) + period.hours;
    }
  }
  return out;
}

export function findTipPoolGaps(input: {
  splits: TipPoolGapSplit[];
  employees: TipParticipantEmployee[];
  hours: Record<string, Record<string, number>>;
  /** Exclusions with a reason, by split id. */
  excludedBySplit: Record<string, string[]>;
}): TipPoolGapRow[] {
  const rows: TipPoolGapRow[] = [];
  const sorted = [...input.splits].sort((a, b) => a.split_date.localeCompare(b.split_date));
  for (const split of sorted) {
    const hoursThatDay: Record<string, number> = {};
    for (const employee of input.employees) {
      const h = input.hours[employee.id]?.[split.split_date];
      if (h) hoursThatDay[employee.id] = h;
    }
    const shares: Record<string, number> = {};
    for (const item of split.items ?? []) {
      shares[item.employee_id] = (shares[item.employee_id] ?? 0) + item.amount;
    }
    const missing = missingTipParticipants({
      employees: input.employees,
      hoursByEmployee: hoursThatDay,
      shareCentsByEmployee: shares,
      excludedIds: input.excludedBySplit[split.id] ?? [],
    });
    for (const person of missing) {
      rows.push({
        employee_id: person.id,
        name: person.name,
        date: split.split_date,
        hours: Math.round(person.hours * 100) / 100,
      });
    }
  }
  return rows;
}

/** Read every row of a query in pages. `what` names the rows in an error. */
async function readAllPages<T>(
  what: string,
  buildPage: (from: number, to: number) => unknown,
): Promise<T[]> {
  try {
    const { rows, capped } = await fetchAllRows<T>((from, to) => asPagedRows<T>(buildPage(from, to)));
    if (capped) throw new Error('the range has too many rows. Use a shorter period');
    return rows;
  } catch (error) {
    const message = (error as { message?: string } | null)?.message ?? String(error);
    throw new Error(`Failed to fetch ${what}: ${message}`);
  }
}

/**
 * Read the employees, punches and exclusions for the splits, and return the
 * gap rows. The caller already read the splits with their items.
 */
export async function fetchTipPoolGaps(
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any, // supabase-js client; its generic type differs between the Deno and Vitest builds
  args: {
  restaurantId: string;
  splits: TipPoolGapSplit[];
  timeZone: string;
}): Promise<TipPoolGapRow[]> {
  const { restaurantId, splits, timeZone } = args;
  if (splits.length === 0) return [];

  const days = splits.map((s) => s.split_date).sort();
  const span = daySpan(days[0], days[days.length - 1]);
  if (span > MAX_GAP_CHECK_DAYS) throw new TipPoolGapRangeTooLongError(span);
  const bounds = restaurantDayBounds(days[0], days[days.length - 1], timeZone);
  const { fetchStart, fetchEnd } = lookaheadPunchFetchRange(bounds.start, bounds.end);

  // The web Tips page checks for missing people only in the full pool model
  // (Tips.tsx requestSave). A percentage contribution split pays the people
  // in its contribution pools, so a worker with no share is not a gap. Read
  // the model first, so the other models skip the employee and punch reads.
  const settingsRes = await supabase
    .from('tip_pool_settings')
    .select('pooling_model')
    .eq('restaurant_id', restaurantId)
    .eq('active', true)
    .maybeSingle();
  if (settingsRes.error) throw new Error(`Failed to fetch tip pool settings: ${settingsRes.error.message}`);
  const poolingModel = (settingsRes.data as { pooling_model?: string } | null)?.pooling_model ?? 'full_pool';
  if (poolingModel !== 'full_pool') return [];

  const employeesRes = await readAllPages<TipParticipantEmployee>('employees', (from, to) =>
    supabase
      .from('employees')
      .select('id, name, status, compensation_type, tip_eligible')
      .eq('restaurant_id', restaurantId)
      .order('id', { ascending: true })
      .range(from, to),
  );
  // Only a tip-eligible employee can be a gap. Read the punches of these
  // employees only, in chunks of ids.
  const eligibleIds = employeesRes.filter(isTipEligible).map((e) => e.id);
  if (eligibleIds.length === 0) return [];

  const startIso = fetchStart.toISOString();
  const endIso = fetchEnd.toISOString();
  const [punchChunks, exclusionChunks] = await Promise.all([
    Promise.all(
      chunk(eligibleIds, EXCLUSION_ID_CHUNK).map((ids) =>
        fetchPunchPages(supabase, restaurantId, startIso, endIso, { employeeIds: ids }),
      ),
    ),
    // A long period can hold more than 1000 exclusion rows. The order is on
    // the unique key (tip_split_id, employee_id), so the pages do not overlap.
    // The split ids go in the URL, so each request takes one chunk of ids.
    Promise.all(
      chunk(splits.map((s) => s.id), EXCLUSION_ID_CHUNK).map((ids) =>
        readAllPages<{ tip_split_id: string; employee_id: string }>('tip exclusions', (from, to) =>
          supabase
            .from('tip_split_exclusions')
            .select('tip_split_id, employee_id')
            .in('tip_split_id', ids)
            .order('tip_split_id', { ascending: true })
            .order('employee_id', { ascending: true })
            .range(from, to),
        ),
      ),
    ),
  ]);
  const punchesRes = punchChunks.flat();
  const exclusionsRes = exclusionChunks.flat();

  const excludedBySplit: Record<string, string[]> = {};
  for (const row of exclusionsRes) {
    (excludedBySplit[row.tip_split_id] ??= []).push(row.employee_id);
  }

  return findTipPoolGaps({
    splits,
    employees: employeesRes,
    hours: hoursByEmployeeDay(punchesRes, timeZone),
    excludedBySplit,
  });
}

/**
 * fetchTipPoolGaps for a tool result. A failure gives `rows: null` and the
 * error text, so the caller can keep its other figures. A range longer than
 * MAX_GAP_CHECK_DAYS gives `rows: null` and a note. It never gives an empty
 * list on a failure or a skip, because an empty list means "checked, no gaps".
 */
export async function fetchTipPoolGapsOrNull(
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any, // supabase-js client; its generic type differs between the Deno and Vitest builds
  args: { restaurantId: string; splits: TipPoolGapSplit[]; timeZone: string },
  log: (message: string, details: Record<string, unknown>) => void = (message, details) =>
    console.error(message, details),
): Promise<{ rows: TipPoolGapRow[] | null; error?: string; note?: string }> {
  try {
    return { rows: await fetchTipPoolGaps(supabase, args) };
  } catch (error) {
    // A skip is not a failure: give the note, and do not log it as an error.
    if (error instanceof TipPoolGapRangeTooLongError) return { rows: null, note: error.message };
    const message = (error as { message?: string } | null)?.message ?? String(error);
    log('[get_tip_summary] the tip pool gap check failed', { restaurant_id: args.restaurantId, error: message });
    return { rows: null, error: message };
  }
}
