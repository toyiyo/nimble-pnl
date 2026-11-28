// Pure logic for the find_coverage connector tool. No I/O, so Vitest can import it.
// The rules come from the shared modules. This file only applies them to one slot:
// - overlap and short rest: findShiftWarnings (shiftWarnings.ts), the shift editor rule;
// - consecutive-day cap: longestConsecutiveRun (schedule-validator.ts);
// - paid hours: paidShiftHours (schedulingContext.ts);
// - time off and availability: the SQL rows from get_slot_conflicts.
import { addDaysToDateStr, formatInstant } from "./labor/restaurantClock.ts";
import { computeHourBudget } from "./schedule-prompt-builder.ts";
import { longestConsecutiveRun } from "./schedule-validator.ts";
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

/** The live shifts of one employee whose local start day is in the week. */
function liveWeekShiftsOf(
  employeeId: string,
  shifts: CoverageShift[],
  weekStart: string,
  weekEnd: string,
  tz: string,
): CoverageShift[] {
  return liveShiftsOf(employeeId, shifts).filter((s) => {
    const day = localDate(s.start_time, tz);
    return day >= weekStart && day <= weekEnd;
  });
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
  for (const s of liveWeekShiftsOf(employeeId, shifts, weekStart, weekEnd, tz)) total += paidShiftHours(s);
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
  const weekShifts = liveWeekShiftsOf(employeeId, shifts, weekStart, weekEnd, tz);
  return new Set(weekShifts.map((s) => localDate(s.start_time, tz)));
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

// ---------------------------------------------------------------------------
// Rules and rank order
// ---------------------------------------------------------------------------

/** The validator drops a shift that makes more than this many days in a row. */
const MAX_CONSECUTIVE_DAYS = 5;

export interface CoverageEmployee {
  id: string;
  name: string;
  position: string | null;
  area: string | null;
  date_of_birth: string | null;
  is_minor: boolean | null;
}

/** One entry of get_slot_conflicts.conflicts. */
export interface SlotConflict {
  type: "time_off" | "availability";
  source: string | null;
  status: string | null;
  start_date: string | null;
  end_date: string | null;
  message: string;
}

/** One row of get_slot_conflicts. */
export interface SlotConflictRow {
  employee_id: string;
  has_recurring_availability: boolean;
  conflicts: SlotConflict[];
}

export interface RankInput {
  slot: Slot & { hours: number };
  tz: string;
  weekStart: string;
  weekEnd: string;
  employees: CoverageEmployee[];
  conflicts: SlotConflictRow[];
  /** Shifts near the slot. They feed the overlap and short-rest rules. */
  nearShifts: CoverageShift[];
  /** Shifts of the week and the streak range. They feed the hours and the streak. */
  wideShifts: CoverageShift[];
  filters: { position?: string; area?: string };
}

export type HardCode = "overlap" | "time_off_approved" | "availability";
export type SoftCode = "short_rest" | "time_off_pending" | "over_hour_cap" | "over_consecutive_days";

export interface Note<C extends string> {
  code: C;
  message: string;
}

export interface Candidate {
  employee_id: string;
  name: string;
  position: string | null;
  area: string | null;
  /** null when the call gives no position filter. */
  position_match: boolean | null;
  /** null when the call gives no area filter. */
  area_match: boolean | null;
  week_hours: number;
  max_weekly_hours: number;
  hours_left: number;
  hours_left_after_slot: number;
  consecutive_days: number;
  availability: "available" | "no_availability_set";
  time_off: { status: string; start_date: string | null; end_date: string | null } | null;
  flags: Note<SoftCode>[];
}

export interface Excluded {
  employee_id: string;
  name: string;
  reasons: Note<HardCode>[];
}

export const RANK_ORDER = ["match", "soft_flags", "hours_left", "consecutive_days", "name"] as const;

function norm(v: string | null | undefined): string {
  return (v ?? "").trim().toLowerCase();
}

function matches(value: string | null, filter: string | undefined): boolean | null {
  if (filter === undefined || norm(filter) === "") return null;
  return norm(value) === norm(filter);
}

function shiftLabel(s: CoverageShift, tz: string): string {
  const start = formatInstant(s.start_time, tz, "HH:mm");
  const end = formatInstant(s.end_time, tz, "HH:mm");
  return `${localDate(s.start_time, tz)} ${start}-${end}`;
}

function matchScore(c: Candidate): number {
  return (c.position_match ? 2 : 0) + (c.area_match ? 1 : 0);
}

function byName(a: { name: string; employee_id: string }, b: { name: string; employee_id: string }): number {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.employee_id === b.employee_id) return 0;
  return a.employee_id < b.employee_id ? -1 : 1;
}

/** The documented rank order. See RANK_ORDER and the tool description. */
export function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    matchScore(b) - matchScore(a) ||
    a.flags.length - b.flags.length ||
    b.hours_left - a.hours_left ||
    a.consecutive_days - b.consecutive_days ||
    byName(a, b)
  );
}

/**
 * Apply the HARD and SOFT rules to every employee and sort the results.
 * HARD: overlap, approved time off, availability conflict. These go to excluded.
 * SOFT: short rest, pending time off, over the hour cap, more than 5 days in a row.
 * Throws when an employee has no get_slot_conflicts row, so a gap never reads as "no conflict".
 */
export function rankCoverage(input: RankInput): { candidates: Candidate[]; excluded: Excluded[] } {
  const { slot, tz, weekStart, weekEnd, filters } = input;
  const rows = new Map(input.conflicts.map((r) => [r.employee_id, r]));
  const candidates: Candidate[] = [];
  const excluded: Excluded[] = [];

  for (const e of input.employees) {
    const row = rows.get(e.id);
    if (!row) throw new Error(`No conflict check for employee ${e.id}`);
    // The overlap reasons go in first, then the SQL reasons in their order.
    const reasons: Note<HardCode>[] = [];
    const flags: Note<SoftCode>[] = [];

    for (const w of slotWarnings(e.id, slot, input.nearShifts)) {
      if (w.type === "overlap") {
        reasons.push({ code: "overlap", message: `Works ${shiftLabel(w.other, tz)}` });
      } else {
        flags.push({
          code: "short_rest",
          message: `${w.rest_hours} h of rest between the slot and the shift ${shiftLabel(w.other, tz)}`,
        });
      }
    }

    let timeOff: Candidate["time_off"] = null;
    for (const c of row.conflicts) {
      if (c.type === "availability") {
        reasons.push({ code: "availability", message: c.message });
      } else if (c.status === "approved") {
        reasons.push({ code: "time_off_approved", message: c.message });
      } else {
        flags.push({ code: "time_off_pending", message: c.message });
        timeOff ??= { status: c.status ?? "pending", start_date: c.start_date, end_date: c.end_date };
      }
    }
    if (reasons.length > 0) {
      excluded.push({ employee_id: e.id, name: e.name, reasons });
      continue;
    }

    const budget = computeHourBudget(e.date_of_birth, weekStart, e.is_minor === true);
    const week = weekHours(e.id, input.wideShifts, weekStart, weekEnd, tz);
    const hoursLeft = round2(budget.max_weekly_hours - week);
    const hoursLeftAfter = round2(hoursLeft - slot.hours);
    if (hoursLeftAfter < 0) {
      flags.push({
        code: "over_hour_cap",
        message: `${round2(week + slot.hours)} h after the slot, cap ${budget.max_weekly_hours} h`,
      });
    }

    const days = weekDays(e.id, input.wideShifts, weekStart, weekEnd, tz);
    days.add(slot.date);
    if (longestConsecutiveRun(days) > MAX_CONSECUTIVE_DAYS) {
      flags.push({
        code: "over_consecutive_days",
        message: `More than ${MAX_CONSECUTIVE_DAYS} days in a row in the week with the slot`,
      });
    }

    candidates.push({
      employee_id: e.id,
      name: e.name,
      position: e.position,
      area: e.area,
      position_match: matches(e.position, filters.position),
      area_match: matches(e.area, filters.area),
      week_hours: week,
      max_weekly_hours: budget.max_weekly_hours,
      hours_left: hoursLeft,
      hours_left_after_slot: hoursLeftAfter,
      consecutive_days: consecutiveDays(e.id, input.wideShifts, slot.date, tz),
      availability: row.has_recurring_availability ? "available" : "no_availability_set",
      time_off: timeOff,
      flags,
    });
  }

  candidates.sort(compareCandidates);
  excluded.sort(byName);
  return { candidates, excluded };
}
