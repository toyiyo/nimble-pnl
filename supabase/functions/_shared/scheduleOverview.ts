/**
 * scheduleOverview.ts
 *
 * Restaurant-day grouping and period logic for the get_schedule_overview AI
 * tool. Pure, with no Deno imports, so Vitest can import this file.
 *
 * A shift's start_time is a UTC instant. Group it by the restaurant's local
 * calendar day (ymdInTimeZone), not the server's UTC day, so a late shift
 * lands on the day staff mean.
 */

import { addDays, calculateDateRange, localTimeFields, restaurantWallClock, ymdInTimeZone, toLocalYMD, PeriodType } from './restaurantDate.ts';
import { positionFields, type PositionFields } from './shiftRowFields.ts';
import { compactConflictsToFit, type ConflictsCompacted } from './shiftConflictFlags.ts';
import { MAX_TOOL_TEXT_CHARS } from './mcpHandler.ts';

export interface ScheduleShiftInput {
  id: string;
  start_time: string;
  end_time: string;
  status: string;
  position?: string | null;
  employee?: { name?: string | null; position?: string | null } | null;
  conflicts?: unknown[];
}

export type ScheduleShiftRow = {
  id: string;
  employee_name: string;
  /** The shift position, else the employee position. */
  position: string | null;
  start_time: string;
  end_time: string;
  /** Wall clock in the restaurant zone, with the offset. */
  start_time_local: string;
  end_time_local: string;
  tz: string;
  status: string;
  conflicts?: unknown[];
} & PositionFields;

/**
 * Group shifts by their restaurant calendar day in `timeZone`. Keeps each
 * day's shifts in the order they arrive (the caller sorts, this groups).
 */
export function groupShiftsByRestaurantDay(
  shifts: ScheduleShiftInput[],
  timeZone: string
): Record<string, ScheduleShiftRow[]> {
  const byDate: Record<string, ScheduleShiftRow[]> = {};
  for (const shift of shifts) {
    const dateKey = ymdInTimeZone(new Date(shift.start_time), timeZone);
    if (!byDate[dateKey]) {
      byDate[dateKey] = [];
    }
    byDate[dateKey].push({
      id: shift.id,
      employee_name: shift.employee?.name || 'Unknown',
      position: shift.position || shift.employee?.position || null,
      start_time: shift.start_time,
      end_time: shift.end_time,
      ...localTimeFields(shift.start_time, shift.end_time, timeZone),
      status: shift.status,
      ...positionFields(shift.position, shift.employee?.position),
      ...(shift.conflicts ? { conflicts: shift.conflicts } : {}),
    });
  }
  return byDate;
}

export interface OverviewTruncation {
  truncated: true;
  shifts_shown: number;
  shifts_omitted: number;
  /** The first day with no rows in the result. Absent when no later day has rows. */
  next_start_date?: string;
  /** Set only when the first day alone is over the limit: the day that is partly shown. */
  partial_day?: string;
  truncation_hint: string;
}

const DAYS_HINT =
  "Some shifts are not shown. Call again with period 'custom', start_date = next_start_date and the same end_date.";
const PARTIAL_DAY_HINT =
  'partial_day has too many shifts to show. Only its first shifts are shown. ' +
  "For later days, call again with period 'custom', start_date = next_start_date and the same end_date.";

/** The largest n in [0, max] where fits(n) is true. fits(0) is not tested. fits must not turn true again after false. */
function largestFit(max: number, fits: (n: number) => boolean): number {
  let lo = 0;
  let hi = max;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * The size limit for the get_schedule_overview data. The margin below the
 * connector text cap holds the evidence list.
 */
export const OVERVIEW_TEXT_LIMIT = MAX_TOOL_TEXT_CHARS - 2000;

/**
 * Keep the get_schedule_overview data below `limit` characters of JSON, so
 * the connector never cuts the text into JSON that is not valid.
 *
 * 1. Data that fits comes back without change.
 * 2. compactConflictsToFit deletes the conflict messages.
 * 3. Then whole days are cut from the end of the period.
 * 4. If the first day alone is over the limit, rows are cut from that day.
 *
 * A cut adds the OverviewTruncation fields. The size test includes them.
 * total_shifts and the other counts stay for the full period.
 */
export function fitOverviewToLimit<T extends { shifts_by_date: Record<string, unknown[]> }>(
  data: T,
  limit: number,
): ConflictsCompacted<T> & Partial<OverviewTruncation> {
  const compact = compactConflictsToFit(data, limit);
  // The same object comes back only when the data fits.
  if (compact === data || JSON.stringify(compact).length < limit) return compact;

  const byDate = compact.shifts_by_date;
  const days = Object.keys(byDate).sort();
  const total = days.reduce((n, day) => n + byDate[day].length, 0);
  const fits = (value: unknown) => JSON.stringify(value).length < limit;

  const withRows = (shiftsByDate: Record<string, unknown[]>, nextStartDate: string | undefined, partialDay?: string) => {
    const shown = Object.values(shiftsByDate).reduce((n, list) => n + list.length, 0);
    const truncation: OverviewTruncation = {
      truncated: true,
      shifts_shown: shown,
      shifts_omitted: total - shown,
      ...(nextStartDate ? { next_start_date: nextStartDate } : {}),
      ...(partialDay ? { partial_day: partialDay } : {}),
      truncation_hint: partialDay ? PARTIAL_DAY_HINT : DAYS_HINT,
    };
    return { ...compact, shifts_by_date: shiftsByDate, ...truncation };
  };

  // The other fields alone are over the limit. Keep the period, the counts and the flags.
  const countsOnly = (): ConflictsCompacted<T> & Partial<OverviewTruncation> => {
    const kept: Record<string, unknown> = { shifts_by_date: {} };
    for (const key of ['period', 'start_date', 'end_date', 'total_shifts', 'conflicted_shift_count', 'pay_hidden']) {
      if (key in compact) kept[key] = (compact as Record<string, unknown>)[key];
    }
    const truncation: OverviewTruncation = {
      truncated: true,
      shifts_shown: 0,
      shifts_omitted: total,
      ...(days[0] ? { next_start_date: days[0] } : {}),
      truncation_hint: "The result is too large. Call again with period 'custom' and a shorter period.",
    };
    const out: Record<string, unknown> = { ...kept, ...truncation };
    // pay_hidden is small with real data. Delete it only if the result is still too large.
    if (!fits(out)) delete out.pay_hidden;
    // The cast is safe for the callers: they read the result only as JSON text.
    return out as unknown as ConflictsCompacted<T> & OverviewTruncation;
  };

  if (days.length === 0) return countsOnly();

  // Step 3: keep the first n whole days. The full data does not fit, so n < days.length.
  const firstDays = (n: number) => withRows(Object.fromEntries(days.slice(0, n).map((d) => [d, byDate[d]])), days[n]);
  const dayCount = largestFit(days.length - 1, (n) => fits(firstDays(n)));
  if (dayCount > 0) return firstDays(dayCount);

  // Step 4: keep the first n rows of the first day. next_start_date moves to the next day, so a
  // caller that follows the hint does not get the same partial day again.
  const firstDay = days[0];
  const firstRows = (n: number) => withRows({ [firstDay]: byDate[firstDay].slice(0, n) }, days[1], firstDay);
  const rows = largestFit(byDate[firstDay].length - 1, (n) => fits(firstRows(n)));
  if (rows > 0) return firstRows(rows);

  // Not one row fits: show no rows, and point to the first day.
  const none = withRows({}, firstDay);
  return fits(none) ? none : countsOnly();
}

/**
 * The start/end restaurant days for get_schedule_overview.
 *
 * `now` must already be the restaurant wall clock (see
 * restaurantWallClock in restaurantDate.ts). 'week' and 'month' look
 * forward from today, unlike calculateDateRange's backward-looking
 * defaults. Every other period defers to calculateDateRange.
 */
export function scheduleOverviewDays(
  period: PeriodType,
  startDateArg: string | undefined,
  endDateArg: string | undefined,
  now: Date
): { startDateStr: string; endDateStr: string } {
  if (period === 'week') {
    return { startDateStr: toLocalYMD(now), endDateStr: toLocalYMD(addDays(now, 7)) };
  }
  if (period === 'month') {
    // One month out from today, day clamped to the target month's last day
    // (2026-01-31 + 1 month -> 2026-02-28, not an overflow into March).
    const targetMonth = now.getMonth() + 1;
    const daysInTargetMonth = new Date(now.getFullYear(), targetMonth + 1, 0).getDate();
    const day = Math.min(now.getDate(), daysInTargetMonth);
    const end = new Date(now.getFullYear(), targetMonth, day);
    return { startDateStr: toLocalYMD(now), endDateStr: toLocalYMD(end) };
  }
  const range = calculateDateRange(period, startDateArg, endDateArg, now);
  return { startDateStr: range.startDateStr, endDateStr: range.endDateStr };
}

export interface ScheduledCostShift {
  employee_id: string;
  start_time: string;
  end_time: string;
  break_duration: number;
}

/**
 * Inputs for calculateScheduledLaborCost, on restaurant days.
 *
 * The cost engine keys each day by runtime-local fields. So give it
 * wall-clock values: startDate and endDate hold the restaurant start and
 * end days, and each shift start moves to the restaurant wall clock. The
 * shift length does not change. Do not pass restaurantDayBounds instants to
 * the engine: it reads the UTC day of the end instant and counts one extra
 * salary day.
 */
export function scheduledCostInputs(
  shifts: ScheduledCostShift[],
  startDateStr: string,
  endDateStr: string,
  timeZone: string
): { shiftData: ScheduledCostShift[]; startDate: Date; endDate: Date } {
  const [sy, sm, sd] = startDateStr.split('-').map(Number);
  const [ey, em, ed] = endDateStr.split('-').map(Number);
  const shiftData = shifts.map((s) => {
    const start = new Date(s.start_time);
    const wallStart = restaurantWallClock(start, timeZone);
    const lengthMs = new Date(s.end_time).getTime() - start.getTime();
    return {
      employee_id: s.employee_id,
      start_time: wallStart.toISOString(),
      end_time: new Date(wallStart.getTime() + lengthMs).toISOString(),
      break_duration: s.break_duration,
    };
  });
  return { shiftData, startDate: new Date(sy, sm - 1, sd), endDate: new Date(ey, em - 1, ed) };
}
