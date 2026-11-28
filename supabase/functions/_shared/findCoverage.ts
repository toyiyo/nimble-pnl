// Pure logic for the find_coverage connector tool. No I/O, so Vitest can import it.
// The rules come from the shared modules. This file only applies them to one slot:
// - overlap and short rest: findShiftWarnings (shiftWarnings.ts), the shift editor rule;
// - consecutive-day cap: longestConsecutiveRun (schedule-validator.ts);
// - paid hours: paidShiftHours (schedulingContext.ts);
// - time off and availability: the SQL rows from get_slot_conflicts.
import { addDaysToDateStr } from "./labor/restaurantClock.ts";
import { findShiftWarnings, type WarnShift } from "./shiftWarnings.ts";
import { localDate, paidShiftHours } from "./schedulingContext.ts";

/** A shift row that the tool loads. */
export interface CoverageShift {
  id: string;
  employee_id: string | null;
  start_time: string;
  end_time: string;
  status: string;
  break_duration?: number | null;
}

/** The proposed slot. date is the restaurant-local start day. */
export interface Slot {
  date: string;
  startIso: string;
  endIso: string;
}

export interface SlotWarning {
  type: "overlap" | "short_rest";
  other: CoverageShift;
  rest_hours?: number;
}

const SLOT_ID = "__slot__";
/** The streak count looks this many days to each side of the slot day. */
export const STREAK_RANGE_DAYS = 6;

function liveShiftsOf(employeeId: string, shifts: CoverageShift[]): CoverageShift[] {
  return shifts.filter((s) => s.employee_id === employeeId && s.status !== "cancelled");
}

/**
 * Overlap and short-rest warnings between the slot and the shifts of one employee.
 * findShiftWarnings gives an overlap on both shifts of a pair, and a short rest on the
 * later shift only. So read both sides, and keep one warning for each other shift.
 */
export function slotWarnings(employeeId: string, slot: Slot, shifts: CoverageShift[]): SlotWarning[] {
  const mine = liveShiftsOf(employeeId, shifts);
  const byId = new Map(mine.map((s) => [s.id, s]));
  const slotShift: WarnShift = {
    id: SLOT_ID,
    employee_id: employeeId,
    start_time: slot.startIso,
    end_time: slot.endIso,
    status: "scheduled",
  };
  const out = new Map<string, SlotWarning>();
  for (const w of findShiftWarnings([...mine, slotShift])) {
    let otherId: string;
    if (w.shift_id === SLOT_ID) otherId = w.other_shift_id;
    else if (w.other_shift_id === SLOT_ID) otherId = w.shift_id;
    else continue;
    const other = byId.get(otherId);
    if (!other) continue;
    const type = w.type === "overlap" ? "overlap" : "short_rest";
    const key = `${type}:${otherId}`;
    if (out.has(key)) continue;
    out.set(key, type === "short_rest" ? { type, other, rest_hours: w.rest_hours ?? 0 } : { type, other });
  }
  return [...out.values()].sort((a, b) => Date.parse(a.other.start_time) - Date.parse(b.other.start_time));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Paid hours of the live shifts of one employee whose local start day is in the week. */
export function weekHours(
  employeeId: string,
  shifts: CoverageShift[],
  weekStart: string,
  weekEnd: string,
  tz: string,
): number {
  let total = 0;
  for (const s of liveShiftsOf(employeeId, shifts)) {
    const day = localDate(s.start_time, tz);
    if (day >= weekStart && day <= weekEnd) total += paidShiftHours(s);
  }
  return round2(total);
}

/** The local start days of the live shifts of one employee in the week. */
export function weekDays(
  employeeId: string,
  shifts: CoverageShift[],
  weekStart: string,
  weekEnd: string,
  tz: string,
): Set<string> {
  const days = new Set<string>();
  for (const s of liveShiftsOf(employeeId, shifts)) {
    const day = localDate(s.start_time, tz);
    if (day >= weekStart && day <= weekEnd) days.add(day);
  }
  return days;
}

/**
 * Days in a row through the slot day if the employee takes the slot. A day counts when a
 * live shift starts on it (local day). The count looks STREAK_RANGE_DAYS to each side.
 */
export function consecutiveDays(employeeId: string, shifts: CoverageShift[], date: string, tz: string): number {
  const days = new Set(liveShiftsOf(employeeId, shifts).map((s) => localDate(s.start_time, tz)));
  let count = 1;
  for (let i = 1; i <= STREAK_RANGE_DAYS && days.has(addDaysToDateStr(date, -i)); i++) count++;
  for (let i = 1; i <= STREAK_RANGE_DAYS && days.has(addDaysToDateStr(date, i)); i++) count++;
  return count;
}
