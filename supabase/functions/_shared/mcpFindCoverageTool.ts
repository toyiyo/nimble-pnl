// Loader for the find_coverage connector tool. It checks the args, loads the rows,
// then calls the pure rankCoverage. The edge entry file only dispatches here.
// Design: docs/superpowers/specs/2026-11-28-find-coverage-design.md section 5.2.
import { MAX_TOOL_TEXT_CHARS } from "./mcpHandler.ts";
import { restaurantDayBounds } from "./restaurantDate.ts";
import {
  addDaysToDateStr,
  formatInstant,
  parseWallClock,
  weekEndDateStr,
  weekStartDateStr,
} from "./labor/restaurantClock.ts";
import { EMPLOYEE_LABOR_SOURCE } from "./employeeLaborColumns.ts";
import { MIN_REST_HOURS } from "./shiftWarnings.ts";
import { localDate } from "./schedulingContext.ts";
import {
  RANK_ORDER,
  rankCoverage,
  STREAK_RANGE_DAYS,
  type Candidate,
  type CoverageEmployee,
  type CoverageShift,
  type Excluded,
  type SlotConflictRow,
} from "./findCoverage.ts";

/** PostgREST stops one response at max_rows (supabase/config.toml). */
const MAX_ROWS = 1000;
/** The near shifts feed the HARD overlap rule. A cut list must not pass as complete. */
export const NEAR_SHIFT_LIMIT = MAX_ROWS;
const EMPLOYEE_CAP = 500;
const SHIFT_PAGE = 1000;
const SHIFT_PAGE_MAX = 10;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const MS_PER_HOUR = 3_600_000;
/** A shift that starts this long before the slot can still overlap it or end too close to it. */
const NEAR_BEFORE_HOURS = MIN_REST_HOURS + 24;
const NEAR_AFTER_HOURS = 24;
const TEXT_LIMIT = MAX_TOOL_TEXT_CHARS - 2000;

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const SHIFT_COLUMNS = "id, employee_id, start_time, end_time, status";
const WIDE_SHIFT_COLUMNS = "id, employee_id, start_time, end_time, status, break_duration";
const EMPLOYEE_COLUMNS = "id, name, position, area, date_of_birth, is_minor, status";

type ArgsError = { ok: false; error: { code: "INVALID_ARGUMENTS" | "DATA_LIMIT"; message: string } };

export interface FindCoverageData {
  tz: string;
  slot: {
    date: string;
    start: string;
    end: string;
    end_date: string;
    hours: number;
    week_start: string;
    week_end: string;
  };
  rank_order: readonly string[];
  candidates: Candidate[];
  candidates_total: number;
  excluded: Excluded[];
  excluded_total: number;
  messages_omitted?: true;
  excluded_cut?: true;
  data_limits?: { sources: string[]; note: string };
}

export type FindCoverageResult =
  | { ok: true; data: FindCoverageData; evidence: { table: string; summary: string }[] }
  | ArgsError;

function invalid(message: string): ArgsError {
  return { ok: false, error: { code: "INVALID_ARGUMENTS", message } };
}

function dataLimit(message: string): ArgsError {
  return { ok: false, error: { code: "DATA_LIMIT", message } };
}

function isRealDate(s: unknown): s is string {
  return typeof s === "string" && YMD.test(s) &&
    !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) &&
    new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
}

function optionalText(v: unknown): v is string | undefined | null {
  return v === undefined || v === null || typeof v === "string";
}

interface ParsedArgs {
  date: string;
  start: string;
  end: string;
  limit: number;
  position?: string;
  area?: string;
}

function parseArgs(raw: unknown): ParsedArgs | ArgsError {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return invalid("Arguments must be an object with date, start and end.");
  }
  const a = raw as Record<string, unknown>;
  if (!isRealDate(a.date)) return invalid("date must be a real YYYY-MM-DD date.");
  if (typeof a.start !== "string" || !HHMM.test(a.start)) return invalid("start must be HH:MM, 00:00 to 23:59.");
  if (typeof a.end !== "string" || !HHMM.test(a.end)) return invalid("end must be HH:MM, 00:00 to 23:59.");
  if (a.end === a.start) return invalid("end must not equal start.");
  const limit = a.limit ?? DEFAULT_LIMIT;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return invalid(`limit must be an integer from 1 to ${MAX_LIMIT}.`);
  }
  if (!optionalText(a.position)) return invalid("position must be text.");
  if (!optionalText(a.area)) return invalid("area must be text.");
  return {
    date: a.date,
    start: a.start,
    end: a.end,
    limit,
    ...(a.position ? { position: a.position } : {}),
    ...(a.area ? { area: a.area } : {}),
  };
}

function must<T>(res: { data: T | null; error: { message: string } | null }, label: string): T {
  if (res.error) throw new Error(`Failed to fetch ${label}: ${res.error.message}`);
  return (res.data ?? []) as T;
}

/** Page through the shifts that start in the window. PostgREST cuts one response at max_rows. */
async function fetchWideShifts(
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  restaurantId: string,
  startIso: string,
  endIso: string,
): Promise<{ rows: CoverageShift[]; truncated: boolean }> {
  const rows: CoverageShift[] = [];
  for (let page = 0; page < SHIFT_PAGE_MAX; page++) {
    const res = await supabase.from("shifts").select(WIDE_SHIFT_COLUMNS)
      .eq("restaurant_id", restaurantId).neq("status", "cancelled")
      .gte("start_time", startIso).lte("start_time", endIso)
      .order("start_time", { ascending: true }).order("id", { ascending: true })
      .range(page * SHIFT_PAGE, (page + 1) * SHIFT_PAGE - 1);
    const batch = must<CoverageShift[]>(res, "shifts");
    rows.push(...batch);
    if (batch.length < SHIFT_PAGE) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function size(data: unknown): number {
  return JSON.stringify(data).length;
}

/**
 * Keep the text below the limit. Delete the flag and reason messages first. Then cut the
 * excluded rows. The codes and the totals stay.
 */
function fitToLimit(data: FindCoverageData): FindCoverageData {
  if (size(data) < TEXT_LIMIT) return data;
  const slim: FindCoverageData = {
    ...data,
    candidates: data.candidates.map((c) => ({ ...c, flags: c.flags.map(({ code }) => ({ code })) })) as Candidate[],
    excluded: data.excluded.map((e) => ({ ...e, reasons: e.reasons.map(({ code }) => ({ code })) })) as Excluded[],
    messages_omitted: true,
  };
  if (size(slim) < TEXT_LIMIT) return slim;
  // Binary search for the most excluded rows that fit.
  let lo = 0;
  let hi = slim.excluded.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (size({ ...slim, excluded: slim.excluded.slice(0, mid), excluded_cut: true }) < TEXT_LIMIT) lo = mid;
    else hi = mid - 1;
  }
  return { ...slim, excluded: slim.excluded.slice(0, lo), excluded_cut: true };
}

export async function runFindCoverage(
  args: unknown,
  restaurantId: string,
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  tz: string,
): Promise<FindCoverageResult> {
  const parsed = parseArgs(args);
  if ("ok" in parsed) return parsed;
  const { date, start, end, limit } = parsed;

  const endDate = end < start ? addDaysToDateStr(date, 1) : date;
  const startIso = parseWallClock(`${date}T${start}`, tz);
  const endIso = parseWallClock(`${endDate}T${end}`, tz);
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!(endMs > startMs)) return invalid("The slot has no length in the restaurant time zone.");
  const slotHours = round2((endMs - startMs) / MS_PER_HOUR);

  const weekStart = weekStartDateStr(date);
  const weekEnd = weekEndDateStr(date);
  const wideFrom = [weekStart, addDaysToDateStr(date, -STREAK_RANGE_DAYS)].sort()[0];
  const wideTo = [weekEnd, addDaysToDateStr(date, STREAK_RANGE_DAYS)].sort()[1];
  const wideBounds = restaurantDayBounds(wideFrom, wideTo, tz);

  const [employeesRes, nearRes, wide, conflictsRes] = await Promise.all([
    supabase.from(EMPLOYEE_LABOR_SOURCE).select(EMPLOYEE_COLUMNS)
      .eq("restaurant_id", restaurantId).eq("is_active", true).order("id").limit(EMPLOYEE_CAP),
    supabase.from("shifts").select(SHIFT_COLUMNS)
      .eq("restaurant_id", restaurantId).neq("status", "cancelled")
      .gte("start_time", new Date(startMs - NEAR_BEFORE_HOURS * MS_PER_HOUR).toISOString())
      .lte("start_time", new Date(endMs + NEAR_AFTER_HOURS * MS_PER_HOUR).toISOString())
      .order("start_time", { ascending: true }).limit(NEAR_SHIFT_LIMIT),
    fetchWideShifts(supabase, restaurantId, wideBounds.start.toISOString(), wideBounds.end.toISOString()),
    supabase.rpc("get_slot_conflicts", { p_restaurant_id: restaurantId, p_start: startIso, p_end: endIso }),
  ]);

  const employees = must<CoverageEmployee[]>(employeesRes, "employees");
  const nearShifts = must<CoverageShift[]>(nearRes, "shifts");
  const conflictRows = must<SlotConflictRow[]>(conflictsRes, "slot conflicts");

  // Fail closed: a cut list here hides a HARD conflict.
  if (nearShifts.length >= NEAR_SHIFT_LIMIT) {
    return dataLimit(`More than ${NEAR_SHIFT_LIMIT - 1} shifts start near the slot. The overlap check cannot be complete.`);
  }
  if (conflictRows.length >= MAX_ROWS) {
    return dataLimit(`The conflict check returned ${MAX_ROWS} rows or more. It can be incomplete.`);
  }
  const checked = new Set(conflictRows.map((r) => r.employee_id));
  const unchecked = employees.filter((e) => !checked.has(e.id)).length;
  if (unchecked > 0) {
    return dataLimit(`The conflict check has no row for ${unchecked} employee(s). Try again.`);
  }

  const { candidates, excluded } = rankCoverage({
    slot: { date, startIso, endIso, hours: slotHours },
    tz,
    weekStart,
    weekEnd,
    employees,
    conflicts: conflictRows,
    nearShifts,
    wideShifts: wide.rows,
    filters: { position: parsed.position, area: parsed.area },
  });

  const limited: string[] = [];
  if (employees.length >= EMPLOYEE_CAP) limited.push("employees");
  if (wide.truncated) limited.push("shifts");

  const data = fitToLimit({
    tz,
    slot: {
      date: localDate(startIso, tz),
      start: formatInstant(startIso, tz, "HH:mm"),
      end: formatInstant(endIso, tz, "HH:mm"),
      end_date: localDate(endIso, tz),
      hours: slotHours,
      week_start: weekStart,
      week_end: weekEnd,
    },
    rank_order: RANK_ORDER,
    candidates: candidates.slice(0, limit),
    candidates_total: candidates.length,
    excluded,
    excluded_total: excluded.length,
    ...(limited.length > 0
      ? {
        data_limits: {
          sources: limited,
          note: limited.includes("shifts")
            ? "These sources hit their row limit. week_hours and consecutive_days can be too low."
            : "These sources hit their row limit. The employee list can be incomplete.",
        },
      }
      : {}),
  });

  return {
    ok: true,
    data,
    evidence: [
      { table: "employees", summary: `${employees.length} active employees checked` },
      { table: "shifts", summary: `${nearShifts.length} shifts near the slot, ${wide.rows.length} in the week and streak range` },
      { table: "get_slot_conflicts", summary: `${conflictRows.length} employees checked for time off and availability` },
    ],
  };
}
