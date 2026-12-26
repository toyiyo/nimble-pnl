import type { LaborTimePunch, LaborEmployee, CompensationType } from './types.ts';
import { DATE_ONLY_RE, toDateOnlyString } from './dateOnly.ts';
import {
  DEFAULT_TIMEZONE,
  businessDayRangeToInstants,
  formatInstant,
  toBusinessDay,
  weekEndDateStr,
  weekStartDateStr,
} from './restaurantClock.ts';
import {
  calculateSalaryForPeriod,
  calculateContractorPayForPeriod,
  calculateDailyRatePay,
} from './compensationCalculations.ts';
import {
  calculateEmployeeOvertime,
  type OvertimeRules as OTRules,
  type OvertimeAdjustment,
} from './overtimeCalculations.ts';
import { periodsInWindow, incompleteShiftsInWindow } from './punchWindow.ts';

// Maximum shift length in hours (shifts longer than this are flagged as incomplete)
const MAX_SHIFT_HOURS = 16;

// Maximum gap between clock_in and clock_out to be considered a valid shift
// This prevents pairing Monday's clock_in with Wednesday's clock_out when there's missing punches
export const MAX_SHIFT_GAP_HOURS = 18;

export interface WorkPeriod {
  startTime: Date;
  endTime: Date;
  hours: number;
  isBreak: boolean;
  // The originating shift's clock-in time. Unlike startTime — which for a
  // post-break work segment is the break-end (handleBreakEnd advances the
  // clock-in anchor) — clockIn stays pinned to the shift's first clock_in.
  // Window attribution filters by this so a break-after-midnight overnight
  // shift is attributed whole to its clock-in period, never split.
  clockIn: Date;
  // The ids of the punches on the two edges of the period. A work period
  // starts at a clock_in or a break_end, and ends at a clock_out or a
  // break_start. A break period starts at a break_start and ends at a
  // break_end. Null when the punch has no id.
  startPunchId?: string | null;
  endPunchId?: string | null;
}

export interface IncompleteShift {
  type: 'missing_clock_out' | 'missing_clock_in' | 'shift_too_long';
  punchTime: Date;
  punchType: string;
  message: string;
}

export interface ManualPayment {
  id?: string;
  date: string;
  amount: number; // In cents
  description?: string;
}

/** One day of commission for one item (D7). `cents` is the commission amount. */
export interface CommissionDay {
  date: string; // 'YYYY-MM-DD' business day
  cents: number;
  itemName: string;
  quantity: number;
}

/** Commission summed by item name, for the Payroll popover (D8). */
export interface CommissionItem {
  itemName: string;
  quantity: number;
  cents: number;
}

export interface EmployeePayroll {
  employeeId: string;
  employeeName: string;
  position: string;
  area: string | null; // Employee's work area (e.g. Front of House, Back of House)
  compensationType: CompensationType; // Type of compensation
  hourlyRate: number; // In cents (for hourly employees)
  regularHours: number;
  overtimeHours: number;
  doubleTimeHours: number;       // Double-time hours worked
  doubleTimePay: number;         // Double-time pay in cents
  dailyOvertimeHours: number;    // Daily OT hours (subset of overtimeHours)
  weeklyOvertimeHours: number;   // Weekly OT hours (subset of overtimeHours)
  regularPay: number; // In cents
  overtimePay: number; // In cents
  salaryPay: number; // In cents (for salaried employees)
  contractorPay: number; // In cents (for contractors)
  dailyRatePay: number; // In cents (for daily_rate employees)
  daysWorked?: number; // Number of days worked (for daily_rate)
  manualPayments: ManualPayment[]; // Manual payments for per-job contractors
  manualPaymentsTotal: number; // Sum of manual payments in cents
  grossPay: number; // In cents
  totalTips: number; // In cents
  tipsPaidOut: number; // In cents - tips already paid out as cash
  tipsOwed: number; // In cents - tips still owed, max(0, totalTips - tipsPaidOut)
  totalPay: number; // In cents (grossPay + tipsOwed)
  commissionPay: number; // In cents. Paid in full and included in grossPay.
  commissionOtPremium: number; // In cents. Commission part of overtimePay plus doubleTimePay.
  commissionItems: CommissionItem[]; // Commission grouped by item name
  incompleteShifts?: IncompleteShift[]; // Anomalies that need manager attention
}

export interface PayrollPeriod {
  startDate: Date;
  endDate: Date;
  employees: EmployeePayroll[];
  totalRegularHours: number;
  totalOvertimeHours: number;
  totalDoubleTimeHours: number;
  totalGrossPay: number; // In cents
  totalTips: number; // In cents
  totalTipsPaidOut: number; // In cents
  totalTipsOwed: number; // In cents
  totalCommission: number; // In cents
  // True when an employee has commission days. The admin payroll load also
  // sets it when the restaurant has commission rules (get_commission_lines).
  commissionsEnabled: boolean;
  // In cents. Commission on sales with no employee match (unmatched or unknown
  // POS login). Payroll does not pay it. Only the admin load sets it.
  unpaidCommissionCents?: number;
}

/**
 * Mutable state object used during shift parsing
 */
interface ShiftParsingState {
  periods: WorkPeriod[];
  incompleteShifts: IncompleteShift[];
  currentClockIn: LaborTimePunch | null;
  currentBreakStart: LaborTimePunch | null;
  // The current shift's original clock-in time, NOT advanced by breaks.
  shiftClockIn: Date | null;
  // The punch that started the current work segment: the clock_in, or the
  // break_end after a break.
  segmentStartPunchId: string | null;
  // Restaurant IANA timezone. Anomaly messages show times in this zone.
  timezone: string;
}

/** Anomaly message time, e.g. "Jul 19, 8:00 PM", in the restaurant zone. */
function formatPunchTime(value: string | Date, timezone: string): string {
  return formatInstant(value, timezone, 'MMM d, h:mm a');
}

/**
 * Handle a clock_in punch
 */
function handleClockIn(
  punch: LaborTimePunch,
  punchTime: Date,
  state: ShiftParsingState
): void {
  // If there's already an open clock_in, check if it's stale (gap too long)
  if (state.currentClockIn) {
    const gapHours = (punchTime.getTime() - new Date(state.currentClockIn.punch_time).getTime()) / (1000 * 60 * 60);
    
    // If gap is too long, the previous clock_in is incomplete (missing clock_out)
    if (gapHours > MAX_SHIFT_GAP_HOURS) {
      state.incompleteShifts.push({
        type: 'missing_clock_out',
        punchTime: new Date(state.currentClockIn.punch_time),
        punchType: 'clock_in',
        message: `Missing clock-out for shift started at ${formatPunchTime(state.currentClockIn.punch_time, state.timezone)}`,
      });
    } else {
      // Two clock_ins in a row within reasonable time - flag the first one
      state.incompleteShifts.push({
        type: 'missing_clock_out',
        punchTime: new Date(state.currentClockIn.punch_time),
        punchType: 'clock_in',
        message: `Consecutive clock-in without clock-out at ${formatPunchTime(state.currentClockIn.punch_time, state.timezone)}`,
      });
    }
  }
  state.currentClockIn = punch;
  state.shiftClockIn = punchTime; // Pin the shift's clock-in; breaks won't move it
  state.segmentStartPunchId = punch.id ?? null;
  state.currentBreakStart = null; // Reset break state
}

/**
 * Handle a clock_out punch
 */
function handleClockOut(
  punch: LaborTimePunch,
  punchTime: Date,
  state: ShiftParsingState
): void {
  if (state.currentClockIn) {
    const startTime = new Date(state.currentClockIn.punch_time);
    const endTime = punchTime;
    const hours = (endTime.getTime() - startTime.getTime()) / (1000 * 60 * 60);

    // Check if shift gap is too long (indicates missing punches in between)
    if (hours > MAX_SHIFT_GAP_HOURS) {
      state.incompleteShifts.push({
        type: 'missing_clock_out',
        punchTime: startTime,
        punchType: 'clock_in',
        message: `Gap of ${hours.toFixed(1)} hours between clock-in (${formatPunchTime(startTime, state.timezone)}) and clock-out (${formatPunchTime(endTime, state.timezone)}) is too long - likely missing punches`,
      });
      // Don't count this shift - it needs manager review
    } else if (hours > MAX_SHIFT_HOURS) {
      // Valid gap but shift is too long - flag but still count it with warning
      state.incompleteShifts.push({
        type: 'shift_too_long',
        punchTime: startTime,
        punchType: 'clock_in',
        message: `Shift of ${hours.toFixed(1)} hours exceeds maximum (${MAX_SHIFT_HOURS}h). Started ${formatPunchTime(startTime, state.timezone)}, ended ${formatPunchTime(endTime, state.timezone)}`,
      });
      // Still count the hours but flag for review
      state.periods.push({
        startTime,
        endTime,
        hours,
        isBreak: false,
        clockIn: state.shiftClockIn ?? startTime,
        startPunchId: state.segmentStartPunchId,
        endPunchId: punch.id ?? null,
      });
    } else {
      // Normal valid shift
      state.periods.push({
        startTime,
        endTime,
        hours,
        isBreak: false,
        clockIn: state.shiftClockIn ?? startTime,
        startPunchId: state.segmentStartPunchId,
        endPunchId: punch.id ?? null,
      });
    }
    state.currentClockIn = null;
    state.shiftClockIn = null;
    state.segmentStartPunchId = null;
    state.currentBreakStart = null;
  } else {
    // Clock out without a clock in - orphan punch
    state.incompleteShifts.push({
      type: 'missing_clock_in',
      punchTime,
      punchType: 'clock_out',
      message: `Clock-out at ${formatPunchTime(punchTime, state.timezone)} has no matching clock-in`,
    });
  }
}

/**
 * Handle a break_start punch
 */
function handleBreakStart(
  punch: LaborTimePunch,
  punchTime: Date,
  state: ShiftParsingState
): void {
  if (state.currentClockIn && !state.currentBreakStart) {
    // Record the work period before break
    const startTime = new Date(state.currentClockIn.punch_time);
    const hours = (punchTime.getTime() - startTime.getTime()) / (1000 * 60 * 60);
    
    if (hours > 0 && hours <= MAX_SHIFT_GAP_HOURS) {
      state.periods.push({
        startTime,
        endTime: punchTime,
        hours,
        isBreak: false,
        clockIn: state.shiftClockIn ?? startTime,
        startPunchId: state.segmentStartPunchId,
        endPunchId: punch.id ?? null,
      });
    }
    state.currentBreakStart = punch;
  }
}

/**
 * Handle a break_end punch
 */
function handleBreakEnd(
  punch: LaborTimePunch,
  punchTime: Date,
  state: ShiftParsingState
): void {
  if (state.currentBreakStart) {
    const breakStartTime = new Date(state.currentBreakStart.punch_time);
    const breakHours = (punchTime.getTime() - breakStartTime.getTime()) / (1000 * 60 * 60);

    // Record the break period
    state.periods.push({
      startTime: breakStartTime,
      endTime: punchTime,
      hours: breakHours,
      isBreak: true,
      clockIn: state.shiftClockIn ?? breakStartTime,
      startPunchId: state.currentBreakStart.id ?? null,
      endPunchId: punch.id ?? null,
    });
    state.segmentStartPunchId = punch.id ?? null;

    // Update clock_in to after break for next work period calculation
    if (state.currentClockIn) {
      state.currentClockIn = {
        ...state.currentClockIn,
        punch_time: punch.punch_time,
      };
    }
    state.currentBreakStart = null;
  }
}

/**
 * Parse time punches into work periods (clock_in → clock_out pairs)
 * 
 * CRITICAL SAFETY RULES:
 * 1. Uses sequential pairing with maximum gap threshold (18 hours)
 * 2. Supports overnight shifts (e.g., 8 PM to 6 AM for nightclubs)
 * 3. Enforces maximum shift length (16 hours by default)
 * 4. Flags incomplete shifts (missing clock_in or clock_out, excessive gaps)
 * 5. Handles duplicate punches (keeps the last one)
 * 
 * Returns both valid work periods and incomplete shifts for manager review
 */
export function parseWorkPeriods(
  punches: LaborTimePunch[],
  // Restaurant IANA timezone. Only the anomaly messages use it.
  timezone: string,
): {
  periods: WorkPeriod[];
  incompleteShifts: IncompleteShift[];
} {
  if (!punches || punches.length === 0) {
    return { periods: [], incompleteShifts: [] };
  }

  const sortedPunches = [...punches].sort(
    (a, b) => new Date(a.punch_time).getTime() - new Date(b.punch_time).getTime()
  );

  // Remove duplicate consecutive punches of the same type (keep the last one)
  const dedupedPunches = deduplicatePunches(sortedPunches);

  const state: ShiftParsingState = {
    periods: [],
    incompleteShifts: [],
    currentClockIn: null,
    currentBreakStart: null,
    shiftClockIn: null,
    segmentStartPunchId: null,
    timezone,
  };

  for (const punch of dedupedPunches) {
    const punchTime = new Date(punch.punch_time);

    switch (punch.punch_type) {
      case 'clock_in':
        handleClockIn(punch, punchTime, state);
        break;
      case 'clock_out':
        handleClockOut(punch, punchTime, state);
        break;
      case 'break_start':
        handleBreakStart(punch, punchTime, state);
        break;
      case 'break_end':
        handleBreakEnd(punch, punchTime, state);
        break;
    }
  }

  // Check for unclosed shifts at end of punch list
  if (state.currentClockIn) {
    state.incompleteShifts.push({
      type: 'missing_clock_out',
      punchTime: new Date(state.currentClockIn.punch_time),
      punchType: 'clock_in',
      message: `Missing clock-out for shift started at ${formatPunchTime(state.currentClockIn.punch_time, state.timezone)}`,
    });
  }

  return { periods: state.periods, incompleteShifts: state.incompleteShifts };
}

/**
 * Remove duplicate consecutive punches of the same type
 * Keeps the LAST punch in a sequence of duplicates (e.g., manager override)
 */
function deduplicatePunches(punches: LaborTimePunch[]): LaborTimePunch[] {
  if (punches.length <= 1) return punches;

  const result: LaborTimePunch[] = [];
  let i = 0;

  while (i < punches.length) {
    const current = punches[i];
    let lastOfType = current;

    // Look ahead for consecutive punches of the same type within 5 minutes
    while (i + 1 < punches.length) {
      const next = punches[i + 1];
      const timeDiff = Math.abs(
        new Date(next.punch_time).getTime() - new Date(lastOfType.punch_time).getTime()
      );
      
      // If same type and within 5 minutes, consider it a duplicate
      if (next.punch_type === current.punch_type && timeDiff < 5 * 60 * 1000) {
        lastOfType = next; // Keep the later one
        i++;
      } else {
        break;
      }
    }

    result.push(lastOfType);
    i++;
  }

  return result;
}

/**
 * Calculate total worked hours (excluding breaks)
 */
export function calculateWorkedHours(punches: LaborTimePunch[]): number {
  // Hours do not depend on the zone. The zone only formats the anomaly
  // messages, and this function drops them.
  const { periods } = parseWorkPeriods(punches, DEFAULT_TIMEZONE);
  return periods
    .filter(p => !p.isBreak)
    .reduce((sum, p) => sum + p.hours, 0);
}

/**
 * Calculate worked hours and return incomplete shifts for review
 */
export function calculateWorkedHoursWithAnomalies(
  punches: LaborTimePunch[],
  // Restaurant IANA timezone for the anomaly messages.
  timezone: string,
): {
  hours: number;
  incompleteShifts: IncompleteShift[];
} {
  const { periods, incompleteShifts } = parseWorkPeriods(punches, timezone);
  const hours = periods
    .filter(p => !p.isBreak)
    .reduce((sum, p) => sum + p.hours, 0);
  return { hours, incompleteShifts };
}

/**
 * Worked hours (excluding breaks) for shifts whose CLOCK-IN falls within
 * [dayStart, dayEnd] — i.e. attributed to the clock-in day, not split at
 * midnight. Callers pass a ±overnight-buffered punch set (so a shift that
 * crosses midnight is paired whole) and the day's local bounds; a shift that
 * started the night before or the next morning is dropped by clock-in
 * attribution, so it is counted exactly once, on the night it began.
 *
 * Used by the Tips "calculate from hours" flow, which is scoped to a single
 * service day. Mirrors calculateWorkedHours but with clock-in-day windowing.
 */
export function calculateWorkedHoursForClockInDay(
  punches: LaborTimePunch[],
  dayStart: Date,
  dayEnd: Date,
): number {
  // Hours do not depend on the zone; this function drops the anomaly messages.
  const { periods } = parseWorkPeriods(punches, DEFAULT_TIMEZONE);
  return periodsInWindow(periods, dayStart, dayEnd)
    .filter(p => !p.isBreak)
    .reduce((sum, p) => sum + p.hours, 0);
}

/**
 * Calculate regular and overtime hours per week
 * Overtime is hours worked beyond 40 in a calendar week at 1.5x rate
 */
export function calculateRegularAndOvertimeHours(totalHours: number): {
  regularHours: number;
  overtimeHours: number;
} {
  const STANDARD_WORK_WEEK = 40;

  if (totalHours <= STANDARD_WORK_WEEK) {
    return {
      regularHours: totalHours,
      overtimeHours: 0,
    };
  }

  return {
    regularHours: STANDARD_WORK_WEEK,
    overtimeHours: totalHours - STANDARD_WORK_WEEK,
  };
}

/**
 * Calculate pay for an employee
 * Handles all compensation types: hourly, salary, contractor, and daily_rate
 * For hourly: partitions punches by calendar week and computes overtime
 * For salary/contractor: calculates prorated pay for the period
 * For daily_rate: counts unique days worked and multiplies by daily rate
 */
export function calculateEmployeePay(
  employee: LaborEmployee,
  punches: LaborTimePunch[],
  tips: number, // In cents
  // Restaurant IANA timezone. Day bucketing (OT banding, daily_rate unique
  // days) is restaurant-local, not host-local. Placed right after the last
  // truly-required parameter (not appended at the end) because TypeScript
  // forbids a required parameter from following an optional one, and
  // periodStartDate/periodEndDate/overtimeRules below are declared with `?`.
  timezone: string,
  periodStartDate?: Date,
  periodEndDate?: Date,
  manualPayments: ManualPayment[] = [],
  tipsPaidOut: number = 0,
  overtimeRules?: OTRules,
  overtimeAdjustments: OvertimeAdjustment[] = [],
  // When true, attribute each shift to its clock-in day and drop periods/
  // incomplete shifts whose anchor punch falls outside [periodStartDate,
  // periodEndDate]. ONLY the payroll path (calculatePayrollPeriod) opts in — it
  // fetches a ±18h buffer so boundary-crossing shifts pair whole first.
  // calculateActualLaborCostForRange leaves this false. It groups the
  // punches by the restaurant-local week of the shift clock-in before the
  // call, and it gives that week as day tokens. It needs no second filter.
  attributeToWindow: boolean = false,
  // Commission days for this employee (D7).
  commissionDays: CommissionDay[] = []
): EmployeePayroll {
  const compensationType = employee.compensation_type || 'hourly';

  let totalRegularHours = 0;
  let totalOvertimeHours = 0;
  let regularPay = 0;
  let overtimePay = 0;
  let doubleTimePay = 0;
  let dailyOvertimeHours = 0;
  let weeklyOvertimeHours = 0;
  let doubleTimeHours = 0;
  let salaryPay = 0;
  let contractorPay = 0;
  let dailyRatePay = 0;
  let daysWorked = 0;
  let commissionOtPremium = 0;
  const allIncompleteShifts: IncompleteShift[] = [];

  const commissionPay = commissionDays.reduce((sum, d) => sum + d.cents, 0);
  const commissionItems = groupCommissionByItem(commissionDays);

  // Calculate based on compensation type
  if (compensationType === 'hourly') {
    const parsed = parseWorkPeriods(punches, timezone);
    if (attributeToWindow && periodStartDate && periodEndDate) {
      // periodStartDate/periodEndDate are calendar-day tokens (see the
      // toDateOnlyString comment below), not instants. Deriving the window
      // instants from the VIEWER's browser day boundaries here -- as this
      // block previously did by comparing punches to periodStartDate/
      // periodEndDate directly -- slides the whole window by the offset
      // difference. A viewer AHEAD of the restaurant (UTC viewer, Chicago
      // restaurant) gets a window that starts too early: it drops the last
      // day's restaurant-evening punches and admits the evening before the
      // period started. A viewer BEHIND it (UTC viewer, Auckland restaurant)
      // gets the mirror image: the first day's restaurant-morning punches
      // drop out and the morning after the period ends creeps in. Route
      // through the restaurant's own zone instead.
      const { start: windowStart, end: windowEnd } = businessDayRangeToInstants(
        toDateOnlyString(periodStartDate),
        toDateOnlyString(periodEndDate),
        timezone,
      );
      parsed.periods = periodsInWindow(parsed.periods, windowStart, windowEnd);
      parsed.incompleteShifts = incompleteShiftsInWindow(parsed.incompleteShifts, windowStart, windowEnd);
    }
    const hoursByDate = new Map<string, number>();

    for (const period of parsed.periods) {
      if (period.isBreak) continue;
      // Band OT (and prorate tips) by the shift's clock-in day, not the segment
      // start. handleBreakEnd advances the clock-in anchor, so a break-after-
      // midnight segment's startTime is the next day/week; keying off clockIn
      // keeps the whole shift's hours in its clock-in day/week for daily+weekly
      // OT and tip proration. Same day as startTime for all non-break-crossing
      // shifts, so only the overnight break case changes. clockIn is a required
      // WorkPeriod field (set on every parseWorkPeriods push site).
      const dateKey = toBusinessDay(period.clockIn, timezone);
      hoursByDate.set(dateKey, (hoursByDate.get(dateKey) ?? 0) + period.hours);
    }

    // Group daily hours by calendar week for per-week OT calculation
    const hoursByWeek = new Map<string, Record<string, number>>();
    for (const [dateStr, hours] of hoursByDate) {
      // The week key is the first day (WEEK_STARTS_ON) of the week of the
      // day string. Day-string math, so the key does not depend on the host.
      const weekKey = weekStartDateStr(dateStr);
      const weekHours = hoursByWeek.get(weekKey) ?? {};
      weekHours[dateStr] = (weekHours[dateStr] ?? 0) + hours;
      hoursByWeek.set(weekKey, weekHours);
    }

    const employeeAdjustments = overtimeAdjustments.filter(a => a.employeeId === employee.id);

    const totalPeriodHours = Array.from(hoursByDate.values()).reduce((sum, h) => sum + h, 0);

    // Group the commission by the same week key as the hours (D7). A week
    // with commission but no hours gets no premium.
    const commissionByWeek = new Map<string, number>();
    for (const day of commissionDays) {
      const weekKey = weekStartDateStr(day.date);
      commissionByWeek.set(weekKey, (commissionByWeek.get(weekKey) ?? 0) + day.cents);
    }

    for (const [weekKey, weekDailyHours] of hoursByWeek) {
      // Filter adjustments to only those whose punchDate falls within this week's dates
      const weekDates = new Set(Object.keys(weekDailyHours));
      const weekAdjustments = employeeAdjustments.filter(a => weekDates.has(a.punchDate));

      // Prorate tips by this week's share of total hours to avoid inflating OT base rate
      const weekHoursTotal = Object.values(weekDailyHours).reduce((sum, h) => sum + h, 0);
      const weekTips = totalPeriodHours > 0
        ? Math.round(tips * (weekHoursTotal / totalPeriodHours))
        : 0;

      const { hours: otHours, pay: otPay } = calculateEmployeeOvertime({
        dailyHours: weekDailyHours,
        rules: overtimeRules,
        isExempt: employee.is_exempt ?? false,
        hourlyRateCents: employee.hourly_rate,
        totalTipsCents: weekTips,
        adjustments: weekAdjustments,
        commissionCents: commissionByWeek.get(weekKey) ?? 0,
      });

      totalRegularHours += otHours.regularHours;
      dailyOvertimeHours += otHours.dailyOvertimeHours;
      weeklyOvertimeHours += otHours.weeklyOvertimeHours;
      doubleTimeHours += otHours.doubleTimeHours;
      totalOvertimeHours += otHours.weeklyOvertimeHours + otHours.dailyOvertimeHours + otHours.doubleTimeHours;

      regularPay += otPay.regularPay;
      overtimePay += otPay.overtimePay;
      doubleTimePay += otPay.doubleTimePay;
      commissionOtPremium += otPay.commissionOtPremium;
    }

    allIncompleteShifts.push(...parsed.incompleteShifts);
    
  } else if (compensationType === 'salary' && periodStartDate && periodEndDate) {
    // Salaried employees: calculate prorated salary for the period
    salaryPay = calculateSalaryForPeriod(employee, periodStartDate, periodEndDate);
    
  } else if (compensationType === 'contractor' && periodStartDate && periodEndDate) {
    // Contractors: calculate prorated payment for the period
    contractorPay = calculateContractorPayForPeriod(employee, periodStartDate, periodEndDate);
    
  } else if (compensationType === 'daily_rate' && periodStartDate && periodEndDate) {
    // Daily rate: count unique days with punches
    const uniqueDays = new Set<string>();

    // Compare calendar-day STRINGS, not Date objects. periodStartDate/
    // periodEndDate are calendar-day tokens, but callers construct them in
    // different ways (e.g. `new Date('2024-01-01')`, which parses as UTC
    // midnight, vs `new Date(2024, 0, 1)`, which is local midnight) -- and
    // dateKey's would-be Date form (via parseDateOnly) is always local
    // midnight. Mixing those conventions makes the boundary comparison
    // host-timezone-dependent. toDateOnlyString reads whatever local
    // calendar day the caller intended, so comparing 'YYYY-MM-DD' strings
    // (safe: lexicographic order matches calendar order) sidesteps the
    // mismatch entirely.
    const periodStartKey = toDateOnlyString(periodStartDate);
    const periodEndKey = toDateOnlyString(periodEndDate);

    punches.forEach(punch => {
      const dateKey = toBusinessDay(punch.punch_time, timezone);

      // Only count days within the pay period
      if (dateKey >= periodStartKey && dateKey <= periodEndKey) {
        uniqueDays.add(dateKey);
      }
    });

    daysWorked = uniqueDays.size;
    dailyRatePay = calculateDailyRatePay(employee, daysWorked);
  }

  // Calculate manual payments total
  const manualPaymentsTotal = manualPayments.reduce((sum, p) => sum + p.amount, 0);

  const grossPay = regularPay + overtimePay + doubleTimePay + salaryPay + contractorPay + dailyRatePay + manualPaymentsTotal + commissionPay;
  const tipsOwed = Math.max(0, tips - tipsPaidOut);
  const totalPay = grossPay + tipsOwed;

  return {
    employeeId: employee.id,
    employeeName: employee.name,
    position: employee.position,
    area: employee.area ?? null,
    compensationType,
    hourlyRate: employee.hourly_rate,
    regularHours: Math.round(totalRegularHours * 100) / 100, // Round to 2 decimals
    overtimeHours: Math.round(totalOvertimeHours * 100) / 100,
    doubleTimeHours: Math.round(doubleTimeHours * 100) / 100,
    doubleTimePay,
    dailyOvertimeHours: Math.round(dailyOvertimeHours * 100) / 100,
    weeklyOvertimeHours: Math.round(weeklyOvertimeHours * 100) / 100,
    regularPay,
    overtimePay,
    salaryPay,
    contractorPay,
    dailyRatePay,
    daysWorked: (compensationType === 'daily_rate' || daysWorked > 0) ? daysWorked : undefined,
    manualPayments,
    manualPaymentsTotal,
    grossPay,
    totalTips: tips,
    tipsPaidOut,
    tipsOwed,
    totalPay,
    commissionPay,
    commissionOtPremium,
    commissionItems,
    incompleteShifts: allIncompleteShifts.length > 0 ? allIncompleteShifts : undefined,
  };
}

/**
 * Sum commission days by item name, in first-seen order.
 */
function groupCommissionByItem(days: CommissionDay[]): CommissionItem[] {
  const byItem = new Map<string, CommissionItem>();
  for (const day of days) {
    const item = byItem.get(day.itemName) ?? { itemName: day.itemName, quantity: 0, cents: 0 };
    item.quantity += day.quantity;
    item.cents += day.cents;
    byItem.set(day.itemName, item);
  }
  return Array.from(byItem.values());
}

/**
 * Format currency from cents to dollars
 */
export function formatCurrency(cents: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  }).format(cents / 100);
}

/**
 * Format hours to 2 decimal places
 */
export function formatHours(hours: number): string {
  return hours.toFixed(2);
}

/**
 * Determine if an employee should appear in a payroll period.
 * 
 * Rules:
 * - Active employees: Always included
 * - Inactive employees: Included only if the payroll period start date
 *   is on or before the end of their deactivation week
 * 
 * This ensures employees get paid for their final week and then stop appearing.
 */
export function shouldIncludeEmployeeInPayroll(
  employee: LaborEmployee,
  // A day token: its local fields are the first day of the payroll period.
  periodStartDate: Date,
  // Restaurant IANA timezone. deactivated_at is an instant; its day is the
  // restaurant-local day.
  timezone: string,
): boolean {
  // Active employees are always included
  if (employee.is_active) return true;
  
  // For inactive employees, check if payroll period overlaps with their last week
  const deactivationDate = employee.deactivated_at || employee.last_active_date;
  if (!deactivationDate) {
    // No deactivation date - shouldn't happen, but include to be safe
    return true;
  }
  
  // The restaurant day of the deactivation. deactivated_at is a timestamptz
  // (an instant); last_active_date is a DATE (already a calendar day).
  const deactivationDay = DATE_ONLY_RE.test(deactivationDate)
    ? deactivationDate
    : toBusinessDay(deactivationDate, timezone);

  // Include if payroll period starts on or before the last day of the
  // deactivation week. Both sides are calendar-day strings.
  return toDateOnlyString(periodStartDate) <= weekEndDateStr(deactivationDay);
}

/**
 * Calculate payroll for a pay period
 * Handles all compensation types: hourly, salary, and contractor
 */
export function calculatePayrollPeriod(
  startDate: Date,
  endDate: Date,
  employees: LaborEmployee[],
  punchesPerEmployee: Map<string, LaborTimePunch[]>,
  tipsPerEmployee: Map<string, number>,
  // Restaurant IANA timezone. Threaded through to calculateEmployeePay so OT
  // banding and daily_rate unique-day counting bucket by the restaurant's day.
  // Placed right after the last truly-required parameter (not appended at
  // the end) because TypeScript forbids a required parameter from following
  // an optional one, and overtimeRules below is declared with `?`.
  timezone: string,
  manualPaymentsPerEmployee: Map<string, ManualPayment[]> = new Map(),
  tipPayoutsPerEmployee: Map<string, number> = new Map(),
  overtimeRules?: OTRules,
  overtimeAdjustments: OvertimeAdjustment[] = [],
  // Commission days per employee id (D7).
  commissionsPerEmployee: Map<string, CommissionDay[]> = new Map()
): PayrollPeriod {
  const employeePayrolls = employees.map(employee => {
    const punches = punchesPerEmployee.get(employee.id) || [];
    const tips = tipsPerEmployee.get(employee.id) || 0;
    const manualPayments = manualPaymentsPerEmployee.get(employee.id) || [];
    const tipsPaidOut = tipPayoutsPerEmployee.get(employee.id) || 0;
    // Pass period dates for salary/contractor calculations
    const commissionDays = commissionsPerEmployee.get(employee.id) || [];
    return calculateEmployeePay(employee, punches, tips, timezone, startDate, endDate, manualPayments, tipsPaidOut, overtimeRules, overtimeAdjustments, true, commissionDays);
  });

  const totalRegularHours = employeePayrolls.reduce((sum, ep) => sum + ep.regularHours, 0);
  const totalOvertimeHours = employeePayrolls.reduce((sum, ep) => sum + ep.overtimeHours, 0);
  const totalDoubleTimeHours = employeePayrolls.reduce((sum, ep) => sum + ep.doubleTimeHours, 0);
  const totalGrossPay = employeePayrolls.reduce((sum, ep) => sum + ep.grossPay, 0);
  const totalTips = employeePayrolls.reduce((sum, ep) => sum + ep.totalTips, 0);
  const totalTipsPaidOut = employeePayrolls.reduce((sum, ep) => sum + ep.tipsPaidOut, 0);
  const totalTipsOwed = employeePayrolls.reduce((sum, ep) => sum + ep.tipsOwed, 0);
  const totalCommission = employeePayrolls.reduce((sum, ep) => sum + ep.commissionPay, 0);
  const commissionsEnabled = Array.from(commissionsPerEmployee.values()).some(days => days.length > 0);

  return {
    startDate,
    endDate,
    employees: employeePayrolls,
    totalRegularHours,
    totalOvertimeHours,
    totalDoubleTimeHours,
    totalGrossPay,
    totalTips,
    totalTipsPaidOut,
    totalTipsOwed,
    totalCommission,
    commissionsEnabled,
  };
}

/**
 * Escape a string value for safe CSV embedding.
 * - Doubles embedded quotes per RFC 4180
 * - Strips carriage returns and newlines to prevent row splitting
 * - Prefixes formula-triggering characters (=, +, -, @) with a single quote
 *   to block spreadsheet formula injection. Leading whitespace/tab characters
 *   before a trigger char are also neutralized, since Excel/Sheets can still
 *   parse `\t=cmd(...)` or ` =cmd(...)` as a live formula.
 * Returns the value wrapped in double quotes.
 *
 * Exported for reuse by other export formats (e.g. `payrollGustoExport.ts`)
 * so the injection-safety fix stays in one place.
 */
export function escapeCsvCell(value: string | null | undefined): string {
  const raw = value ?? '';
  const noNewlines = raw.replace(/\r?\n/g, ' ');
  const escapedQuotes = noNewlines.replace(/"/g, '""');
  const neutralized = /^\s*[=+\-@]/.test(escapedQuotes) ? `'${escapedQuotes}` : escapedQuotes;
  return `"${neutralized}"`;
}

/**
 * A money cell of the payroll CSV. "$1,000.00" has a comma, so the cell is in
 * quotes. A smaller amount stays as it is.
 */
function csvMoney(cents: number): string {
  const text = formatCurrency(cents);
  return text.includes(',') ? `"${text}"` : text;
}

/**
 * Export payroll to CSV format
 */
export function exportPayrollToCSV(payrollPeriod: PayrollPeriod): string {
  const headers = [
    'Employee Name',
    'Position',
    'Area',
    'Hourly Rate',
    'Regular Hours',
    'Overtime Hours',
    'Double-Time Hours',
    'Daily OT Hours',
    'Weekly OT Hours',
    'Regular Pay',
    'Overtime Pay',
    'Double-Time Pay',
    'Commission',
    'Gross Pay',
    'Tips Earned',
    'Tips Paid',
    'Tips Owed',
    'Total Pay',
  ].join(',');

  const rows = payrollPeriod.employees.map(ep => [
    escapeCsvCell(ep.employeeName),
    escapeCsvCell(ep.position),
    escapeCsvCell(ep.area),
    csvMoney(ep.hourlyRate),
    formatHours(ep.regularHours),
    formatHours(ep.overtimeHours),
    formatHours(ep.doubleTimeHours),
    formatHours(ep.dailyOvertimeHours),
    formatHours(ep.weeklyOvertimeHours),
    csvMoney(ep.regularPay),
    csvMoney(ep.overtimePay),
    csvMoney(ep.doubleTimePay),
    // Blank when commissions are off for the period (D8).
    payrollPeriod.commissionsEnabled ? csvMoney(ep.commissionPay) : '',
    csvMoney(ep.grossPay),
    csvMoney(ep.totalTips),
    csvMoney(ep.tipsPaidOut),
    csvMoney(ep.tipsOwed),
    csvMoney(ep.totalPay),
  ].join(','));

  const totalRegularPay = payrollPeriod.employees.reduce((sum, ep) => sum + ep.regularPay, 0);
  const totalOvertimePay = payrollPeriod.employees.reduce((sum, ep) => sum + ep.overtimePay, 0);
  const totalDoubleTimePay = payrollPeriod.employees.reduce((sum, ep) => sum + ep.doubleTimePay, 0);
  const totalDailyOtHours = payrollPeriod.employees.reduce((sum, ep) => sum + ep.dailyOvertimeHours, 0);
  const totalWeeklyOtHours = payrollPeriod.employees.reduce((sum, ep) => sum + ep.weeklyOvertimeHours, 0);

  const totalRow = [
    '"TOTAL"',
    '""', // Position — blank for TOTAL row
    '""', // Area — blank for TOTAL row
    '""', // Hourly Rate — blank for TOTAL row
    formatHours(payrollPeriod.totalRegularHours),
    formatHours(payrollPeriod.totalOvertimeHours),
    formatHours(payrollPeriod.totalDoubleTimeHours),
    formatHours(totalDailyOtHours),
    formatHours(totalWeeklyOtHours),
    csvMoney(totalRegularPay),
    csvMoney(totalOvertimePay),
    csvMoney(totalDoubleTimePay),
    payrollPeriod.commissionsEnabled ? csvMoney(payrollPeriod.totalCommission) : '',
    csvMoney(payrollPeriod.totalGrossPay),
    csvMoney(payrollPeriod.totalTips),
    csvMoney(payrollPeriod.totalTipsPaidOut),
    csvMoney(payrollPeriod.totalTipsOwed),
    csvMoney(payrollPeriod.totalGrossPay + payrollPeriod.totalTipsOwed),
  ].join(',');

  return [headers, ...rows, '', totalRow].join('\n');
}
