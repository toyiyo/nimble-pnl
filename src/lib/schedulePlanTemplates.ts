/**
 * Template snapshots store restaurant-local wall clocks. Every conversion in
 * this file uses the restaurant zone `tz`, never the browser zone: a manager
 * whose device zone differs from the restaurant zone must save and apply the
 * same hours as a manager in the restaurant.
 *
 * `weekStart` is a calendar date that the UI picks
 * (host-local midnight), so `formatLocalDate` reads them correctly. This is
 * the same rule as `copyWeekShifts.ts`.
 */

import { format } from 'date-fns';

import type { Shift, TemplateShiftSnapshot } from '@/types/scheduling';

import { daysBetweenDateStrs, isValidTimezone, toBusinessDay } from '@/lib/restaurantClock';
import { formatLocalDate, requireTz } from '@/lib/shiftInterval';
import { getWeekEnd } from '@/hooks/useShiftPlanner';

// The template planner lives in the shared module, so the app and the MCP
// use one copy. Same import pattern as `restaurantClock.ts`.
export {
  loadWeekPlanInput,
  planChangeCount,
  planWeek,
} from '../../supabase/functions/_shared/weekTemplatePlan';
export type {
  FlagView,
  SkipReason,
  WeekPlan,
} from '../../supabase/functions/_shared/weekTemplatePlan';

const DAYS_PER_WEEK = 7;

/** Throw `INVALID_DATE` when `tz` is missing or is not a known IANA zone. */
function requireValidTz(tz: string | null | undefined): asserts tz is string {
  requireTz(tz);
  if (!isValidTimezone(tz)) {
    throw new TypeError('INVALID_DATE');
  }
}

// One `HH:MM:SS` formatter per zone. `formatLocalTimeInTz` and date-fns-tz
// `formatInTimeZone` read host getters off a shifted `Date`, so they move a
// wall clock that falls in a DST gap of the browser zone by one hour.
// `Intl.DateTimeFormat` with `timeZone` reads no host getters.
const wallClockFormatterCache = new Map<string, Intl.DateTimeFormat>();

/** The restaurant-local `HH:MM:SS` wall clock of an instant. */
function formatWallClock(iso: string, tz: string): string {
  let dtf = wallClockFormatterCache.get(tz);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    wallClockFormatterCache.set(tz, dtf);
  }
  const parts = Object.fromEntries(dtf.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return `${parts.hour}:${parts.minute}:${parts.second}`;
}

export function buildTemplateSnapshot(
  shifts: Shift[],
  weekStart: Date,
  tz: string,
): TemplateShiftSnapshot[] {
  requireValidTz(tz);
  const weekStartStr = formatLocalDate(weekStart);

  return shifts
    .filter((s) => s.status !== 'cancelled')
    .map((shift) => ({
      day_offset: daysBetweenDateStrs(weekStartStr, toBusinessDay(shift.start_time, tz)),
      start_time: formatWallClock(shift.start_time, tz),
      end_time: formatWallClock(shift.end_time, tz),
      break_duration: shift.break_duration,
      position: shift.position,
      employee_id: shift.employee_id,
      employee_name: shift.employee?.name ?? 'Unknown',
      notes: shift.notes ?? null,
    }))
    // The shift list can hold shifts from the previous or the next restaurant
    // week when the browser zone differs from the restaurant zone. They are
    // not part of this week, and `day_offset` must stay in 0..6.
    .filter((snap) => snap.day_offset >= 0 && snap.day_offset < DAYS_PER_WEEK);
}

/** 'Oct 5 – Oct 11'. The dates are local calendar days (week picker values). */
export function formatWeekRange(start: Date, end: Date): string {
  return `${format(start, 'MMM d')} – ${format(end, 'MMM d')}`;
}

/** True when the whole week that starts on `monday` is before today. */
export function isPastWeek(monday: Date | null, today: Date = new Date()): boolean {
  if (!monday) return false;
  const startOfToday = new Date(today);
  startOfToday.setHours(0, 0, 0, 0);
  return getWeekEnd(monday) < startOfToday;
}
