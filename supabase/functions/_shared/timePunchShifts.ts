/**
 * timePunchShifts.ts
 *
 * Restaurant-day shift rows for the get_time_punches AI tool. Pure, with no
 * Deno imports, so Vitest can import this file.
 *
 * A punch's clock-in time is a UTC instant. `date` groups it by the
 * restaurant's local calendar day (ymdInTimeZone), not the server's UTC day,
 * so a late clock-in lands on the day staff mean.
 *
 * This module does not call calculateHoursPerEmployee. That function also
 * feeds startDate/endDate to calculateSalaryForPeriod and
 * calculateContractorPayForPeriod, which read UTC calendar fields — an
 * instant bounds would count one extra day. The get_time_punches output
 * never reads those totals, so this module skips that path.
 */

import { parseWorkPeriods } from './labor/payrollCalculations.ts';
import { getEmployeeSnapshotForDate } from './labor/compensationCalculations.ts';
import type {
  CompensationType,
  LaborEmployee as Employee,
  LaborTimePunch as TimePunch,
} from './labor/types.ts';
import { localIso, localTimeFields, ymdInTimeZone } from './restaurantDate.ts';
import { appendOpenShiftClockOuts } from './labor/openShiftPunches.ts';

export interface TimePunchShift {
  employee_id: string;
  employee_name: string;
  position: string | null;
  compensation_type: CompensationType;
  start_time: string;
  end_time: string;
  /** Wall clock in the restaurant zone, with the offset. */
  start_time_local: string;
  end_time_local: string;
  tz: string;
  hours: number;
  cost_cents: number | null;
  date: string;
  /**
   * The ids of the punches on the edges of the period, for update_time_punch
   * and delete_time_punch. Next to a break, the edge is the break punch:
   * clock_out_punch_id is the break_start id and clock_in_punch_id is the
   * break_end id.
   */
  clock_in_punch_id: string | null;
  clock_out_punch_id: string | null;
}

/**
 * Build one row per work period (clock-in/out pair), scoped to `bounds`.
 *
 * Keeps a period when `bounds.start <= startTime <= bounds.end`, it is not a
 * break, and `hours >= minHours`. An overnight period whose clock-out lands
 * after `bounds.end` is still kept — only the clock-in decides membership.
 *
 * `date` is `ymdInTimeZone(clockIn, timeZone)`, the shift's clock-in day. The pay snapshot for cost
 * uses that same day: an hourly snapshot gives `hourly_rate x hours`; salary,
 * contractor, and daily_rate give `null` (period-allocated, not per-shift).
 */
export function buildTimePunchShifts(
  employees: Employee[],
  punches: TimePunch[],
  bounds: { start: Date; end: Date },
  timeZone: string,
  minHours: number,
): TimePunchShift[] {
  const employeesById: Record<string, Employee> = {};
  for (const employee of employees) {
    employeesById[employee.id] = employee;
  }

  const punchesByEmployee: Record<string, TimePunch[]> = {};
  for (const punch of punches) {
    if (!punchesByEmployee[punch.employee_id]) {
      punchesByEmployee[punch.employee_id] = [];
    }
    punchesByEmployee[punch.employee_id].push(punch);
  }

  const shifts: TimePunchShift[] = [];

  for (const [employeeId, employeePunches] of Object.entries(punchesByEmployee)) {
    const employee = employeesById[employeeId];
    if (!employee) continue;

    const { periods } = parseWorkPeriods(employeePunches, timeZone);
    periods.forEach((period) => {
      if (period.isBreak) return;
      if (period.hours < minHours) return;
      // The shift's clock-in decides the day, so a segment after a break past
      // midnight stays on the day the shift started.
      const clockIn = period.clockIn ?? period.startTime;
      if (clockIn < bounds.start || clockIn > bounds.end) return;

      const day = ymdInTimeZone(clockIn, timeZone);
      const snapshot = getEmployeeSnapshotForDate(employee, day);
      const cost_cents =
        snapshot.compensation_type === 'hourly' && snapshot.hourly_rate
          ? Math.round(snapshot.hourly_rate * period.hours)
          : null;

      shifts.push({
        employee_id: employeeId,
        employee_name: employee.name,
        position: employee.position ?? null,
        compensation_type: snapshot.compensation_type,
        start_time: period.startTime.toISOString(),
        end_time: period.endTime.toISOString(),
        ...localTimeFields(period.startTime.toISOString(), period.endTime.toISOString(), timeZone),
        hours: Number(period.hours.toFixed(4)),
        cost_cents,
        date: day,
        // The parser keeps the id of the punch on each edge: a clock_in or a
        // break_end at the start, a clock_out or a break_start at the end.
        // A fix of a period next to a break thus edits the break punch.
        clock_in_punch_id: period.startPunchId ?? null,
        clock_out_punch_id: period.endPunchId ?? null,
      });
    });
  }

  return shifts;
}

/**
 * The punches at or before `now`. A punch after now (a clock-out saved ahead
 * of time) did not occur yet. openPunchRows uses this cutoff, and a caller
 * that lists the closed shifts next to the open shifts must use it too, or
 * one shift shows as closed and as open.
 */
export function punchesUpTo<T extends { punch_time: string }>(punches: T[], now: Date): T[] {
  return punches.filter((p) => new Date(p.punch_time).getTime() <= now.getTime());
}

/** An open shift: the employee is clocked in now. */
export interface OpenPunchRow {
  open: true;
  employee_id: string;
  employee_name: string;
  position: string | null;
  start_time: string;
  start_time_local: string;
  tz: string;
  date: string;
  /** The worked hours from the clock-in to now, without the closed breaks. */
  hours_so_far: number;
  on_break: boolean;
  clock_in_punch_id: string | null;
}

const HOUR_MS = 3_600_000;

/**
 * One row for each employee who is clocked in at `now`: the last punch is not
 * `clock_out`, and the last `clock_in` is at most 16 h old and inside
 * `bounds`. This is the rule of `appendOpenShiftClockOuts`
 * (labor/openShiftPunches.ts). The rows of `buildTimePunchShifts` never hold
 * an open shift. A segment before a break of an open shift is a completed
 * row: withoutOpenShiftSegments takes it out, so the two lists do not
 * overlap.
 */
export function openPunchRows(
  employees: Employee[],
  punches: TimePunch[],
  bounds: { start: Date; end: Date },
  timeZone: string,
  now: Date,
): OpenPunchRow[] {
  const employeesById = new Map(employees.map((e) => [e.id, e]));
  // A punch after now (a clock-out saved ahead of time) did not occur yet,
  // so it does not close the shift. rawPunchRows still lists it.
  const past = punchesUpTo(punches, now);
  const byEmployee = new Map<string, TimePunch[]>();
  for (const punch of past) {
    const list = byEmployee.get(punch.employee_id) ?? [];
    list.push(punch);
    byEmployee.set(punch.employee_id, list);
  }

  // The open-shift rule (last punch not clock_out, clock-in at most 16 h old)
  // is the rule of appendOpenShiftClockOuts. It adds a synthetic clock_out
  // for each open employee.
  const openIds = new Set(
    appendOpenShiftClockOuts(past, now)
      .filter((p) => p.punch_type === 'clock_out' && String(p.id).startsWith('synthetic-'))
      .map((p) => p.employee_id),
  );

  const rows: OpenPunchRow[] = [];
  for (const [employeeId, list] of byEmployee) {
    const employee = employeesById.get(employeeId);
    if (!employee || !openIds.has(employeeId)) continue;
    const sorted = [...list].sort((a, b) => new Date(a.punch_time).getTime() - new Date(b.punch_time).getTime());
    const last = sorted[sorted.length - 1];
    if (!last || last.punch_type === 'clock_out') continue;
    const clockInIndex = sorted.map((p) => p.punch_type).lastIndexOf('clock_in');
    if (clockInIndex < 0) continue;
    // A clock_out after the last clock_in closes that shift. A later punch
    // (an orphan break_start) does not open it again.
    if (sorted.slice(clockInIndex + 1).some((p) => p.punch_type === 'clock_out')) continue;
    const clockIn = sorted[clockInIndex];
    const start = new Date(clockIn.punch_time);
    const age = now.getTime() - start.getTime();
    if (start < bounds.start || start > bounds.end) continue;

    // Worked time: from the clock-in to now, less each break.
    let breakMs = 0;
    let breakStart: number | null = null;
    for (const p of sorted.slice(clockInIndex + 1)) {
      const at = new Date(p.punch_time).getTime();
      if (p.punch_type === 'break_start' && breakStart === null) breakStart = at;
      if (p.punch_type === 'break_end' && breakStart !== null) {
        breakMs += at - breakStart;
        breakStart = null;
      }
    }
    if (breakStart !== null) breakMs += now.getTime() - breakStart;

    rows.push({
      open: true,
      employee_id: employeeId,
      employee_name: employee.name,
      position: employee.position ?? null,
      start_time: start.toISOString(),
      start_time_local: localIso(start.toISOString(), timeZone),
      tz: timeZone,
      date: ymdInTimeZone(start, timeZone),
      hours_so_far: Number(((age - breakMs) / HOUR_MS).toFixed(4)),
      on_break: last.punch_type === 'break_start',
      clock_in_punch_id: clockIn.id ?? null,
    });
  }
  return rows.sort((a, b) => (a.start_time < b.start_time ? -1 : 1));
}

/**
 * The completed rows without the segments of the open shifts. A break in an
 * open shift closes a segment (clock-in to break start), and
 * buildTimePunchShifts gives a row for it. hours_so_far of the open row
 * already counts that time. The open shift starts at the last clock-in of
 * the employee, so each segment of that employee that starts at or after
 * it is part of the open shift. The earlier shifts stay.
 */
export function withoutOpenShiftSegments<T extends { employee_id: string; start_time: string }>(
  shifts: T[],
  openRows: { employee_id: string; start_time: string }[],
): T[] {
  const openStart = new Map(openRows.map((o) => [o.employee_id, Date.parse(o.start_time)]));
  return shifts.filter((s) => {
    const start = openStart.get(s.employee_id);
    return start === undefined || Date.parse(s.start_time) < start;
  });
}

/** One raw punch, for update_time_punch and delete_time_punch. */
export interface RawPunchRow {
  punch_id: string;
  employee_id: string;
  employee_name: string;
  punch_type: string;
  punch_time: string;
  punch_time_local: string;
  tz: string;
}

/**
 * Every punch of the employees in `bounds`, newest first, with its id. The
 * work periods of `buildTimePunchShifts` hide the break punches and the
 * earlier of two clock-ins less than 5 minutes apart, so a fix of those
 * punches needs this list.
 */
export function rawPunchRows(
  employees: Employee[],
  punches: TimePunch[],
  bounds: { start: Date; end: Date },
  timeZone: string,
  limit: number,
): { rows: RawPunchRow[]; has_more: boolean } {
  const names = new Map(employees.map((e) => [e.id, e.name]));
  const inPeriod = punches
    .filter((p) => names.has(p.employee_id) && p.id)
    .filter((p) => {
      const at = new Date(p.punch_time);
      return at >= bounds.start && at <= bounds.end;
    })
    .sort((a, b) => new Date(b.punch_time).getTime() - new Date(a.punch_time).getTime());
  const rows = inPeriod.slice(0, limit).map((p) => ({
    punch_id: String(p.id),
    employee_id: p.employee_id,
    employee_name: names.get(p.employee_id) ?? '',
    punch_type: p.punch_type,
    punch_time: new Date(p.punch_time).toISOString(),
    punch_time_local: localIso(new Date(p.punch_time).toISOString(), timeZone),
    tz: timeZone,
  }));
  return { rows, has_more: inPeriod.length > limit };
}
