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
import { missingTipParticipants, type TipParticipantEmployee } from './labor/tipParticipants.ts';
import { OVERNIGHT_BUFFER_HOURS } from './labor/punchWindow.ts';
import type { LaborTimePunch } from './labor/types.ts';
import { restaurantDayBounds } from './restaurantDate.ts';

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

/** PostgREST returns at most this many rows for one request (max_rows). */
export const PUNCH_PAGE_SIZE = 1000;
/** A stop for a runaway read: 200 pages is 200,000 punches. */
const MAX_PUNCH_PAGES = 200;

/**
 * Read every punch in the window, one page at a time. One request stops at
 * max_rows without an error, and that drops the last days of the range.
 */
async function fetchPunchPages(
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any, // supabase-js client; its generic type differs between the Deno and Vitest builds
  restaurantId: string,
  startIso: string,
  endIso: string,
): Promise<LaborTimePunch[]> {
  const rows: LaborTimePunch[] = [];
  for (let page = 0; page < MAX_PUNCH_PAGES; page++) {
    const from = page * PUNCH_PAGE_SIZE;
    const { data, error } = await supabase
      .from('time_punches')
      .select('id, employee_id, restaurant_id, punch_time, punch_type')
      .eq('restaurant_id', restaurantId)
      .gte('punch_time', startIso)
      .lte('punch_time', endIso)
      .order('punch_time', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + PUNCH_PAGE_SIZE - 1);
    if (error) throw new Error(`Failed to fetch time punches: ${error.message}`);
    const pageRows = (data ?? []) as LaborTimePunch[];
    rows.push(...pageRows);
    if (pageRows.length < PUNCH_PAGE_SIZE) return rows;
  }
  throw new Error('Failed to fetch time punches: the range has too many punches. Use a shorter period.');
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
  const bounds = restaurantDayBounds(days[0], days[days.length - 1], timeZone);
  const fetchEnd = new Date(bounds.end.getTime() + OVERNIGHT_BUFFER_HOURS * 3600 * 1000);

  const [settingsRes, employeesRes, punchesRes, exclusionsRes] = await Promise.all([
    supabase
      .from('tip_pool_settings')
      .select('pooling_model')
      .eq('restaurant_id', restaurantId)
      .eq('active', true)
      .maybeSingle(),
    readAllPages<TipParticipantEmployee>('employees', (from, to) =>
      supabase
        .from('employees')
        .select('id, name, status, compensation_type, tip_eligible')
        .eq('restaurant_id', restaurantId)
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchPunchPages(supabase, restaurantId, bounds.start.toISOString(), fetchEnd.toISOString()),
    // A long period can hold more than 1000 exclusion rows. The order is on
    // the unique key (tip_split_id, employee_id), so the pages do not overlap.
    readAllPages<{ tip_split_id: string; employee_id: string }>('tip exclusions', (from, to) =>
      supabase
        .from('tip_split_exclusions')
        .select('tip_split_id, employee_id')
        .in('tip_split_id', splits.map((s) => s.id))
        .order('tip_split_id', { ascending: true })
        .order('employee_id', { ascending: true })
        .range(from, to),
    ),
  ]);

  if (settingsRes.error) throw new Error(`Failed to fetch tip pool settings: ${settingsRes.error.message}`);
  // The web Tips page checks for missing people only in the full pool model
  // (Tips.tsx requestSave). A percentage contribution split pays the people
  // in its contribution pools, so a worker with no share is not a gap.
  const poolingModel = (settingsRes.data as { pooling_model?: string } | null)?.pooling_model ?? 'full_pool';
  if (poolingModel !== 'full_pool') return [];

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
