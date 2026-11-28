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
import { compactConflictsToFit } from './shiftConflictFlags.ts';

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
  /** The first day with rows not shown. It is partly shown only when the first day alone is over the limit. */
  next_start_date: string;
  truncation_hint: string;
}

const TRUNCATION_HINT =
  "Some shifts are not shown. Call again with period 'custom', start_date = next_start_date and the same end_date.";

/** The largest n in [0, max] where fits(n) is true. fits must be true for 0 and must not turn true again after false. */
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
): T & { conflict_messages_omitted?: true } & Partial<OverviewTruncation> {
  const compact = compactConflictsToFit(data, limit);
  if (JSON.stringify(compact).length < limit) return compact;

  const days = Object.keys(compact.shifts_by_date).sort();
  // No rows to cut: the size comes from the other fields.
  if (days.length === 0) return compact;
  const total = days.reduce((n, day) => n + compact.shifts_by_date[day].length, 0);

  const build = (dayCount: number, firstDayRows?: number) => {
    const shiftsByDate: Record<string, unknown[]> = {};
    let shown = 0;
    if (firstDayRows !== undefined) {
      if (firstDayRows > 0) shiftsByDate[days[0]] = compact.shifts_by_date[days[0]].slice(0, firstDayRows);
      shown = firstDayRows;
    } else {
      for (const day of days.slice(0, dayCount)) {
        shiftsByDate[day] = compact.shifts_by_date[day];
        shown += shiftsByDate[day].length;
      }
    }
    const truncation: OverviewTruncation = {
      truncated: true,
      shifts_shown: shown,
      shifts_omitted: total - shown,
      next_start_date: firstDayRows !== undefined ? days[0] : days[dayCount],
      truncation_hint: TRUNCATION_HINT,
    };
    return { ...compact, shifts_by_date: shiftsByDate, ...truncation };
  };
  const fits = (value: unknown) => JSON.stringify(value).length < limit;

  // The JSON grows with each day kept, so a binary search finds the cut.
  const dayCount = largestFit(days.length - 1, (n) => n === 0 || fits(build(n)));
  if (dayCount > 0) return build(dayCount);

  const firstDay = compact.shifts_by_date[days[0]];
  const rows = largestFit(firstDay.length - 1, (n) => n === 0 || fits(build(0, n)));
  return build(0, rows);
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
