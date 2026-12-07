/**
 * The MCP attendance reports: get_attendance_exceptions and get_coverage_gaps.
 * Both tools only read. Both need the owner or manager role.
 *
 * Design D12: each punch and each shift has the restaurant day of its start
 * (`toBusinessDay`), so a late shift near UTC midnight stays on its day. An
 * open shift (the employee is clocked in) counts until now.
 */

import { fetchPunchPages } from './labor/fetchPunchPages.ts';
import { parseWorkPeriods } from './labor/payrollCalculations.ts';
import type { LaborEmployee, LaborTimePunch } from './labor/types.ts';
import {
  addDaysToDateStr,
  daysBetweenDateStrs,
  toBusinessDay,
  weekEndDateStr,
  weekStartDateStr,
} from './labor/restaurantClock.ts';
import { localIso, restaurantDayBounds } from './restaurantDate.ts';
import { openPunchRows } from './timePunchShifts.ts';
import { fail, isRealDay, readAllRows, requireId, runHandler, type ToolResult, type WebToolContext } from './mcpWriteFlow.ts';
import { ATTENDANCE_RULES, COVERAGE_MIN_MINUTES_DEFAULT, COVERAGE_MIN_MINUTES_MAX } from './mcpWebToolLimits.ts';

type Row = Record<string, unknown>;

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;
/** The clock-out of a late shift can fall on the next day. */
const LOOKAHEAD_MS = 18 * HOUR_MS;
const MAX_RANGE_DAYS = 31;
const MAX_ROWS = 500;
/** The shift read starts this long before the range, so a shift that starts the day before and runs into it is read. */
const SHIFT_LOOKBACK_MS = 24 * HOUR_MS;
/** A clock-in with no clock-out matches a scheduled shift when it is at most this early. */
const MISSING_OUT_MATCH_EARLY_MS = 2 * HOUR_MS;

export { ATTENDANCE_RULES };

export type ExceptionType =
  | 'late_in'
  | 'early_in'
  | 'late_out'
  | 'early_out'
  | 'no_show'
  | 'missing_clock_out'
  | 'unscheduled_punch'
  | 'long_day'
  | 'overtime_week';

interface Employee {
  id: string;
  name: string;
  position?: string | null;
  area?: string | null;
}

export interface ScheduledShift {
  id: string;
  employee_id: string;
  start: Date;
  end: Date;
  /** An unpublished shift gives no no_show and no coverage gap: the employee did not see it. */
  published: boolean;
}

/** One worked shift: from the clock-in to the clock-out, or to now when open. */
export interface ActualShift {
  employee_id: string;
  in: Date;
  out: Date;
  open: boolean;
  hours: number;
  /** The worked parts, without the breaks. */
  segments: { start: Date; end: Date }[];
  /**
   * True for a clock-in with no clock-out that is older than the open-shift
   * limit (16 h). Its hours are unknown, so `hours` is 0 and `out` is `in`.
   */
  missing_clock_out?: boolean;
}

export interface AttendanceException {
  date: string;
  type: ExceptionType;
  employee: { id: string; name: string | null };
  shift_id: string | null;
  scheduled_start_local: string | null;
  scheduled_end_local: string | null;
  actual_in_local: string | null;
  actual_out_local: string | null;
  open: boolean;
  minutes?: number;
  hours?: number;
  week_start?: string;
}

export interface CoverageGap {
  area: string;
  date: string;
  start_local: string;
  end_local: string;
  minutes: number;
  scheduled: number;
  present: number;
  short_by: number;
  missing: { id: string; name: string | null }[];
}

// ---------------------------------------------------------------------------
// Pure parts
// ---------------------------------------------------------------------------

/**
 * The worked shifts of the punches: the closed shifts of `parseWorkPeriods`,
 * plus one open shift for each employee who is clocked in at `now`.
 */
export function buildActualShifts(
  employees: Employee[],
  punches: LaborTimePunch[],
  bounds: { start: Date; end: Date },
  tz: string,
  now: Date,
): ActualShift[] {
  const byEmployee = new Map<string, LaborTimePunch[]>();
  for (const p of punches) byEmployee.set(p.employee_id, [...(byEmployee.get(p.employee_id) ?? []), p]);
  // Key: employee id and clock-in time. An open shift after a break merges
  // into the closed part that parseWorkPeriods already gives for it.
  const byShift = new Map<string, ActualShift>();
  const missingOut: ActualShift[] = [];
  for (const [employeeId, list] of byEmployee) {
    const byClockIn = new Map<number, ActualShift>();
    const parsed = parseWorkPeriods(list, tz);
    // A clock-in with no clock-out. parseWorkPeriods puts it in
    // incompleteShifts, not in periods.
    for (const gap of parsed.incompleteShifts) {
      if (gap.type !== 'missing_clock_out' || gap.punchType !== 'clock_in') continue;
      // After a break, parseWorkPeriods reports the break end. Use the
      // clock-in of that shift.
      const clockIn = list
        .filter((x) => x.punch_type === 'clock_in' && new Date(x.punch_time) <= gap.punchTime)
        .reduce<Date | null>((latest, x) => {
          const at = new Date(x.punch_time);
          return latest === null || at > latest ? at : latest;
        }, null) ?? gap.punchTime;
      missingOut.push({
        employee_id: employeeId,
        in: clockIn,
        out: clockIn,
        open: false,
        hours: 0,
        segments: [],
        missing_clock_out: true,
      });
    }
    for (const period of parsed.periods) {
      const key = period.clockIn.getTime();
      const shift = byClockIn.get(key) ?? {
        employee_id: employeeId,
        in: period.clockIn,
        out: period.endTime,
        open: false,
        hours: 0,
        segments: [],
      };
      if (period.endTime > shift.out) shift.out = period.endTime;
      if (!period.isBreak) {
        shift.hours += period.hours;
        shift.segments.push({ start: period.startTime, end: period.endTime });
      }
      byClockIn.set(key, shift);
    }
    for (const [key, shift] of byClockIn) byShift.set(`${employeeId}|${key}`, shift);
  }
  // openPunchRows reads only id, name, and position of an employee.
  for (const row of openPunchRows(employees as unknown as LaborEmployee[], punches, bounds, tz, now)) {
    const start = new Date(row.start_time);
    const key = `${row.employee_id}|${start.getTime()}`;
    const closed = byShift.get(key);
    // The work after the last punch (a break end, or the clock-in) runs to now.
    const segments = closed ? [...closed.segments] : [];
    if (!row.on_break) segments.push({ start: closed ? closed.out : start, end: now });
    byShift.set(key, {
      employee_id: row.employee_id,
      in: start,
      out: now,
      open: true,
      hours: row.hours_so_far,
      segments,
    });
  }
  // An open shift (at most 16 h old) is also a clock-in with no clock-out.
  // The open row wins.
  const openKeys = new Set([...byShift.values()].filter((a) => a.open).map((a) => `${a.employee_id}|${a.in.getTime()}`));
  const missing = missingOut.filter((a) => !openKeys.has(`${a.employee_id}|${a.in.getTime()}`));
  return [...byShift.values(), ...missing].sort((a, b) => a.in.getTime() - b.in.getTime());
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function minutesBetween(a: Date, b: Date): number {
  return Math.round((a.getTime() - b.getTime()) / MIN_MS);
}

/**
 * Matches each scheduled shift to the worked shift of the same employee that
 * overlaps it, with the clock-in nearest to the scheduled start. A worked
 * shift matches one scheduled shift only. A clock-in with no clock-out has no
 * end: it matches when it is before the scheduled end and at most 2 h before
 * the scheduled start.
 */
export function matchShifts(
  scheduled: ScheduledShift[],
  actual: ActualShift[],
): { pairs: { shift: ScheduledShift; actual: ActualShift | null }[]; unmatched: ActualShift[] } {
  const used = new Set<ActualShift>();
  const pairs = [...scheduled]
    .sort((a, b) => a.start.getTime() - b.start.getTime())
    .map((shift) => {
      const overlaps = (a: ActualShift) =>
        a.missing_clock_out
          ? a.in < shift.end && a.in.getTime() >= shift.start.getTime() - MISSING_OUT_MATCH_EARLY_MS
          : a.in < shift.end && a.out > shift.start;
      const candidates = actual.filter((a) => !used.has(a) && a.employee_id === shift.employee_id && overlaps(a));
      candidates.sort(
        (x, y) => Math.abs(x.in.getTime() - shift.start.getTime()) - Math.abs(y.in.getTime() - shift.start.getTime()),
      );
      const match = candidates[0] ?? null;
      if (match) used.add(match);
      return { shift, actual: match };
    });
  return { pairs, unmatched: actual.filter((a) => !used.has(a)) };
}

/**
 * The attendance exceptions of the range (design D12). The rules:
 *   - Each scheduled shift matches one worked shift (see matchShifts).
 *   - No match: no_show, when the start is more than lateInMinutes ago and
 *     the shift is published.
 *   - A match with no clock-out: missing_clock_out. It is not a no_show.
 *   - Other matches: late_in, early_in, late_out, early_out by the
 *     thresholds of ATTENDANCE_RULES. An open shift gives no early_out.
 *   - A worked shift with no match: unscheduled_punch (or missing_clock_out).
 *   - long_day and overtime_week add the hours of the restaurant day and of
 *     the Monday week.
 * Each row has the restaurant day of its start.
 */
export function findAttendanceExceptions(input: {
  employees: Employee[];
  scheduled: ScheduledShift[];
  actual: ActualShift[];
  startDay: string;
  endDay: string;
  tz: string;
  now: Date;
}): AttendanceException[] {
  const { tz, now, startDay, endDay } = input;
  const names = new Map(input.employees.map((e) => [e.id, e.name]));
  const inRange = (day: string) => day >= startDay && day <= endDay;
  const local = (d: Date | null) => (d ? localIso(d.toISOString(), tz) : null);
  const out: AttendanceException[] = [];
  const push = (
    type: ExceptionType,
    employeeId: string,
    date: string,
    shift: ScheduledShift | null,
    actual: ActualShift | null,
    extra: Partial<AttendanceException> = {},
  ) =>
    out.push({
      date,
      type,
      employee: { id: employeeId, name: names.get(employeeId) ?? null },
      shift_id: shift?.id ?? null,
      scheduled_start_local: local(shift?.start ?? null),
      scheduled_end_local: local(shift?.end ?? null),
      actual_in_local: local(actual?.in ?? null),
      actual_out_local: actual && !actual.open && !actual.missing_clock_out ? local(actual.out) : null,
      open: actual?.open ?? false,
      ...extra,
    });

  const { pairs, unmatched } = matchShifts(input.scheduled, input.actual);
  for (const { shift, actual } of pairs) {
    const date = toBusinessDay(shift.start, tz);
    if (!inRange(date)) continue;
    if (!actual) {
      if (shift.published && now.getTime() - shift.start.getTime() > ATTENDANCE_RULES.lateInMinutes * MIN_MS) {
        push('no_show', shift.employee_id, date, shift, null);
      }
      continue;
    }
    if (actual.missing_clock_out) {
      push('missing_clock_out', shift.employee_id, date, shift, actual);
      continue;
    }
    const inDelta = minutesBetween(actual.in, shift.start);
    if (inDelta > ATTENDANCE_RULES.lateInMinutes) push('late_in', shift.employee_id, date, shift, actual, { minutes: inDelta });
    if (-inDelta > ATTENDANCE_RULES.earlyInMinutes) push('early_in', shift.employee_id, date, shift, actual, { minutes: -inDelta });
    const outDelta = minutesBetween(actual.out, shift.end);
    if (outDelta > ATTENDANCE_RULES.lateOutMinutes) push('late_out', shift.employee_id, date, shift, actual, { minutes: outDelta });
    if (!actual.open && -outDelta > ATTENDANCE_RULES.earlyOutMinutes) {
      push('early_out', shift.employee_id, date, shift, actual, { minutes: -outDelta });
    }
  }
  for (const actual of unmatched) {
    const date = toBusinessDay(actual.in, tz);
    if (!inRange(date)) continue;
    if (actual.missing_clock_out) push('missing_clock_out', actual.employee_id, date, null, actual);
    else push('unscheduled_punch', actual.employee_id, date, null, actual, { hours: round2(actual.hours) });
  }

  const dayHours = new Map<string, number>();
  const weekHours = new Map<string, number>();
  for (const a of input.actual) {
    const day = toBusinessDay(a.in, tz);
    const dayKey = `${a.employee_id}|${day}`;
    const weekKey = `${a.employee_id}|${weekStartDateStr(day)}`;
    dayHours.set(dayKey, (dayHours.get(dayKey) ?? 0) + a.hours);
    weekHours.set(weekKey, (weekHours.get(weekKey) ?? 0) + a.hours);
  }
  for (const [key, hours] of dayHours) {
    const [employeeId, day] = key.split('|');
    if (inRange(day) && hours > ATTENDANCE_RULES.longDayHours) {
      push('long_day', employeeId, day, null, null, { hours: round2(hours) });
    }
  }
  for (const [key, hours] of weekHours) {
    const [employeeId, week] = key.split('|');
    const overlaps = week <= endDay && addDaysToDateStr(week, 6) >= startDay;
    if (overlaps && hours > ATTENDANCE_RULES.overtimeWeekHours) {
      push('overtime_week', employeeId, week, null, null, { hours: round2(hours), week_start: week });
    }
  }

  const rank: ExceptionType[] = ['no_show', 'missing_clock_out', 'late_in', 'early_in', 'early_out', 'late_out', 'unscheduled_punch', 'long_day', 'overtime_week'];
  return out.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      String(a.employee.name).localeCompare(String(b.employee.name)) ||
      rank.indexOf(a.type) - rank.indexOf(b.type),
  );
}

/**
 * The time spans in which an area has fewer people at work than on the
 * schedule. The window ends at `now`, so the report holds only the past. A
 * span shorter than `minMinutes` is left out.
 */
export function findCoverageGaps(input: {
  employees: Employee[];
  scheduled: ScheduledShift[];
  actual: ActualShift[];
  window: { start: Date; end: Date };
  tz: string;
  minMinutes: number;
  area?: string | null;
}): CoverageGap[] {
  const { window, tz } = input;
  if (window.end <= window.start) return [];
  const byId = new Map(input.employees.map((e) => [e.id, e]));
  const areaOf = (id: string) => byId.get(id)?.area?.trim() || 'Unassigned';
  const clamp = (s: Date, e: Date) => ({
    start: new Date(Math.max(s.getTime(), window.start.getTime())),
    end: new Date(Math.min(e.getTime(), window.end.getTime())),
  });
  type Span = { employee_id: string; start: Date; end: Date };
  const areas = new Map<string, { sched: Span[]; present: Span[] }>();
  const bucket = (area: string) => {
    const b = areas.get(area) ?? { sched: [], present: [] };
    areas.set(area, b);
    return b;
  };
  for (const s of input.scheduled) {
    if (!s.published) continue;
    const c = clamp(s.start, s.end);
    if (c.end > c.start) bucket(areaOf(s.employee_id)).sched.push({ employee_id: s.employee_id, ...c });
  }
  for (const a of input.actual) {
    for (const seg of a.segments) {
      const c = clamp(seg.start, seg.end);
      if (c.end > c.start) bucket(areaOf(a.employee_id)).present.push({ employee_id: a.employee_id, ...c });
    }
  }

  const gaps: CoverageGap[] = [];
  for (const [area, { sched, present }] of [...areas].sort(([a], [b]) => a.localeCompare(b))) {
    if (input.area && area.toLowerCase() !== input.area.toLowerCase()) continue;
    const cuts = [...new Set([...sched, ...present].flatMap((s) => [s.start.getTime(), s.end.getTime()]))].sort((a, b) => a - b);
    let open: { start: number; end: number; scheduled: number; present: number; missing: string[] } | null = null;
    const close = () => {
      if (open && open.end - open.start >= input.minMinutes * MIN_MS) {
        const start = new Date(open.start);
        gaps.push({
          area,
          date: toBusinessDay(start, tz),
          start_local: localIso(start.toISOString(), tz),
          end_local: localIso(new Date(open.end).toISOString(), tz),
          minutes: Math.round((open.end - open.start) / MIN_MS),
          scheduled: open.scheduled,
          present: open.present,
          short_by: open.scheduled - open.present,
          missing: open.missing.map((id) => ({ id, name: byId.get(id)?.name ?? null })),
        });
      }
      open = null;
    };
    for (let i = 0; i + 1 < cuts.length; i++) {
      const [from, to] = [cuts[i], cuts[i + 1]];
      const covers = (s: Span) => s.start.getTime() <= from && s.end.getTime() >= to;
      const schedIds = new Set(sched.filter(covers).map((s) => s.employee_id));
      const presentIds = new Set(present.filter(covers).map((s) => s.employee_id));
      const short = schedIds.size - presentIds.size;
      if (short <= 0) {
        close();
        continue;
      }
      const missing = [...schedIds].filter((id) => !presentIds.has(id)).sort();
      const same =
        open !== null &&
        open.end === from &&
        open.scheduled === schedIds.size &&
        open.present === presentIds.size &&
        open.missing.join() === missing.join();
      if (same && open) open.end = to;
      else {
        close();
        open = { start: from, end: to, scheduled: schedIds.size, present: presentIds.size, missing };
      }
    }
    close();
  }
  return gaps;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

function readRange(args: Row, ctx: WebToolContext): { startDay: string; endDay: string } {
  const today = toBusinessDay(ctx.now, ctx.tz);
  const startDay = args.start_date === undefined ? today : args.start_date;
  const endDay = args.end_date === undefined ? startDay : args.end_date;
  if (!isRealDay(startDay) || !isRealDay(endDay)) fail('INVALID_ARGUMENTS', 'start_date and end_date must be real YYYY-MM-DD dates.');
  if (endDay < startDay) fail('INVALID_ARGUMENTS', 'end_date must be on or after start_date.');
  if (daysBetweenDateStrs(startDay, endDay) + 1 > MAX_RANGE_DAYS) {
    fail('INVALID_ARGUMENTS', `The range must be ${MAX_RANGE_DAYS} days or fewer.`);
  }
  return { startDay, endDay };
}

async function loadReportData(ctx: WebToolContext, startDay: string, endDay: string) {
  const range = restaurantDayBounds(startDay, endDay, ctx.tz);
  const weeks = restaurantDayBounds(weekStartDateStr(startDay), weekEndDateStr(endDay), ctx.tz);
  const punchBounds = { start: weeks.start, end: new Date(weeks.end.getTime() + LOOKAHEAD_MS) };
  // One read stops at max_rows (1000) with no error: read every page.
  const loadEmployees = () =>
    readAllRows<Employee>(
      (from, to) =>
        ctx.supabase
          .from('employees')
          .select('id, name, position, area')
          .eq('restaurant_id', ctx.restaurantId)
          .order('id', { ascending: true })
          .range(from, to),
      'the employees',
    );
  // The shifts that are not cancelled. A draft shift is read too: a punch can
  // match it, but it gives no no_show.
  const loadShifts = () =>
    readAllRows<Row>(
      (from, to) =>
        ctx.supabase
          .from('shifts')
          .select('id, employee_id, start_time, end_time, is_published')
          .eq('restaurant_id', ctx.restaurantId)
          .gte('start_time', new Date(range.start.getTime() - SHIFT_LOOKBACK_MS).toISOString())
          .lte('start_time', range.end.toISOString())
          .neq('status', 'cancelled')
          .order('start_time', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      'the shifts',
    );
  const [employees, shifts, punches] = await Promise.all([
    loadEmployees(),
    loadShifts(),
    fetchPunchPages(ctx.supabase, ctx.restaurantId, punchBounds.start.toISOString(), punchBounds.end.toISOString()),
  ]);
  const scheduled: ScheduledShift[] = shifts
    .filter((s) => s.employee_id)
    .map((s) => ({
      id: String(s.id),
      employee_id: String(s.employee_id),
      start: new Date(String(s.start_time)),
      end: new Date(String(s.end_time)),
      published: s.is_published !== false,
    }));
  const actual = buildActualShifts(employees, punches, punchBounds, ctx.tz, ctx.now);
  return { range, employees, scheduled, actual };
}

async function getAttendanceExceptions(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const { startDay, endDay } = readRange(args, ctx);
  const employeeId = args.employee_id === undefined ? null : requireId(args, 'employee_id');
  const data = await loadReportData(ctx, startDay, endDay);
  const keep = <T extends { employee_id: string }>(rows: T[]) => (employeeId ? rows.filter((r) => r.employee_id === employeeId) : rows);
  const all = findAttendanceExceptions({
    employees: data.employees,
    scheduled: keep(data.scheduled),
    actual: keep(data.actual),
    startDay,
    endDay,
    tz: ctx.tz,
    now: ctx.now,
  });
  const counts: Record<string, number> = {};
  for (const e of all) counts[e.type] = (counts[e.type] ?? 0) + 1;
  return {
    ok: true,
    data: {
      tz: ctx.tz,
      start_date: startDay,
      end_date: endDay,
      rules: ATTENDANCE_RULES,
      counts,
      count: all.length,
      truncated: all.length > MAX_ROWS,
      exceptions: all.slice(0, MAX_ROWS),
    },
  };
}

async function getCoverageGaps(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const { startDay, endDay } = readRange(args, ctx);
  const minMinutes = args.min_minutes ?? COVERAGE_MIN_MINUTES_DEFAULT;
  if (typeof minMinutes !== 'number' || !Number.isInteger(minMinutes) || minMinutes < 1 || minMinutes > COVERAGE_MIN_MINUTES_MAX) {
    fail('INVALID_ARGUMENTS', `min_minutes must be a whole number from 1 to ${COVERAGE_MIN_MINUTES_MAX}.`);
  }
  if (args.area !== undefined && typeof args.area !== 'string') fail('INVALID_ARGUMENTS', 'area must be text.');
  const data = await loadReportData(ctx, startDay, endDay);
  const window = { start: data.range.start, end: new Date(Math.min(data.range.end.getTime(), ctx.now.getTime())) };
  const gaps = findCoverageGaps({
    employees: data.employees,
    scheduled: data.scheduled,
    actual: data.actual,
    window,
    tz: ctx.tz,
    minMinutes,
    area: (args.area as string | undefined) ?? null,
  });
  const byArea: Record<string, { gaps: number; short_minutes: number }> = {};
  for (const g of gaps) {
    const a = (byArea[g.area] ??= { gaps: 0, short_minutes: 0 });
    a.gaps += 1;
    a.short_minutes += g.minutes * g.short_by;
  }
  return {
    ok: true,
    data: {
      tz: ctx.tz,
      start_date: startDay,
      end_date: endDay,
      checked_until_local: window.end > window.start ? localIso(window.end.toISOString(), ctx.tz) : null,
      note: 'Only the past is checked: the window ends now. A clocked-in employee counts as present until now.',
      by_area: byArea,
      count: gaps.length,
      truncated: gaps.length > MAX_ROWS,
      gaps: gaps.slice(0, MAX_ROWS),
    },
  };
}

/** The entry of the 2 report tools. The dispatcher checks the role first. */
export function runAttendanceReport(name: string, args: Row, ctx: WebToolContext): Promise<ToolResult> {
  return runHandler(async () => {
    switch (name) {
      case 'get_attendance_exceptions':
        return getAttendanceExceptions(args, ctx);
      case 'get_coverage_gaps':
        return getCoverageGaps(args, ctx);
      default:
        return fail('INVALID_ARGUMENTS', `${name} is not a report tool.`);
    }
  });
}
