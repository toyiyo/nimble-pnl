// Loader for the find_coverage connector tool. It checks the args, loads the rows,
// then calls the pure rankCoverage.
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
import { localDate } from "./schedulingContext.ts";
import {
  MissingConflictRowError,
  RANK_ORDER,
  rankCoverage,
  round2,
  STREAK_RANGE_DAYS,
  type Candidate,
  type CoverageEmployee,
  type CoverageShift,
  type Excluded,
  type RankKey,
  type SlotConflictRow,
} from "./findCoverage.ts";

/** PostgREST stops one response at max_rows (supabase/config.toml). */
const MAX_ROWS = 1000;
const EMPLOYEE_CAP = 500;
const SHIFT_PAGE = 1000;
/** The shift load stops here and fails closed. */
export const MAX_SHIFT_ROWS = 10_000;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const MS_PER_HOUR = 3_600_000;
export const TEXT_LIMIT = MAX_TOOL_TEXT_CHARS - 2000;

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const SHIFT_COLUMNS = "id, employee_id, start_time, end_time, status, break_duration";
const EMPLOYEE_COLUMNS = "id, name, position, area, date_of_birth, is_minor";

type LimitSource = "employees";

const LIMIT_NOTES: Record<LimitSource, string> = {
  employees: "The employee list hit its row limit. Some employees can be missing.",
};

type ToolError = { ok: false; error: { code: "INVALID_ARGUMENTS" | "DATA_LIMIT"; message: string } };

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
  rank_order: readonly RankKey[];
  candidates: Candidate[];
  candidates_total: number;
  excluded: Excluded[];
  excluded_total: number;
  messages_omitted?: true;
  candidates_cut?: true;
  excluded_cut?: true;
  data_limits?: { sources: LimitSource[]; notes: string[] };
}

export type FindCoverageResult =
  | { ok: true; data: FindCoverageData; evidence: { table: string; summary: string }[] }
  | ToolError;

function invalid(message: string): ToolError {
  return { ok: false, error: { code: "INVALID_ARGUMENTS", message } };
}

function dataLimit(message: string): ToolError {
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

function parseArgs(raw: unknown): ParsedArgs | ToolError {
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

/** Log the database error on the server. The caller gets only the source name. */
function must<T>(res: { data: T | null; error: { message: string } | null }, label: string): T {
  if (res.error) {
    console.error(`find_coverage: failed to fetch ${label}`, res.error);
    throw new Error(`Failed to fetch ${label}.`);
  }
  return (res.data ?? []) as T;
}

/**
 * Page through the live shifts that start in the window. Each page continues after the last row
 * read, by the (start_time, id) sort key. So a row deleted between two requests cannot shift the
 * later rows past the next page, and a max_rows below SHIFT_PAGE cannot skip rows. The loop stops
 * only on an empty page. More than MAX_SHIFT_ROWS rows gives truncated: true.
 */
async function fetchShifts(
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any, // supabase-js client; its generic type differs between the Deno and Vitest builds
  restaurantId: string,
  startIso: string,
  endIso: string,
): Promise<{ rows: CoverageShift[]; truncated: boolean }> {
  const rows: CoverageShift[] = [];
  for (;;) {
    // Ask for one row past the cap, so exactly MAX_SHIFT_ROWS rows is not a false limit.
    const want = Math.min(SHIFT_PAGE, MAX_SHIFT_ROWS + 1 - rows.length);
    let query = supabase.from("shifts").select(SHIFT_COLUMNS)
      .eq("restaurant_id", restaurantId).neq("status", "cancelled")
      .gte("start_time", startIso).lte("start_time", endIso);
    const last = rows[rows.length - 1];
    if (last) {
      // Quote the values: a timestamp holds ":" and "+", which the or() syntax can misread.
      query = query.or(
        `start_time.gt."${last.start_time}",and(start_time.eq."${last.start_time}",id.gt."${last.id}")`,
      );
    }
    const res = await query
      .order("start_time", { ascending: true }).order("id", { ascending: true })
      .limit(want);
    const batch = must<CoverageShift[]>(res, "shifts");
    if (batch.length === 0) return { rows, truncated: false };
    rows.push(...batch);
    if (rows.length > MAX_SHIFT_ROWS) return { rows: rows.slice(0, MAX_SHIFT_ROWS), truncated: true };
  }
}

function size(data: unknown): number {
  return JSON.stringify(data).length;
}

/** The largest n (0 to max) for which fits(n) is true. fits must be true for 0 and monotone. */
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
 * Keep the text below the limit. Delete the flag and reason messages first. Then cut the
 * excluded rows, then the lowest-ranked candidates. The codes and the totals stay.
 */
function fitToLimit(data: FindCoverageData): FindCoverageData {
  if (size(data) < TEXT_LIMIT) return data;
  const slim: FindCoverageData = {
    ...data,
    candidates: data.candidates.map((c) => ({ ...c, flags: c.flags.map(({ code }) => ({ code })) })),
    excluded: data.excluded.map((e) => ({ ...e, reasons: e.reasons.map(({ code }) => ({ code })) })),
    messages_omitted: true,
  };
  if (size(slim) < TEXT_LIMIT) return slim;
  const cutExcluded = (n: number): FindCoverageData => ({
    ...slim,
    excluded: slim.excluded.slice(0, n),
    ...(n < slim.excluded.length ? { excluded_cut: true as const } : {}),
  });
  const keepExcluded = largestFit(slim.excluded.length, (n) => size(cutExcluded(n)) < TEXT_LIMIT);
  const withExcluded = cutExcluded(keepExcluded);
  if (size(withExcluded) < TEXT_LIMIT) return withExcluded;
  const cutCandidates = (n: number): FindCoverageData => ({
    ...withExcluded,
    candidates: withExcluded.candidates.slice(0, n),
    candidates_cut: true,
  });
  return cutCandidates(largestFit(withExcluded.candidates.length, (n) => size(cutCandidates(n)) < TEXT_LIMIT));
}

export async function runFindCoverage(
  args: unknown,
  restaurantId: string,
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any, // supabase-js client; its generic type differs between the Deno and Vitest builds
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
  // Raw hours go to the rules. Only the value in the output is rounded.
  const slotHours = (endMs - startMs) / MS_PER_HOUR;

  const weekStart = weekStartDateStr(date);
  const weekEnd = weekEndDateStr(date);
  // One shift load covers the week, the streak range, and the overlap and rest checks.
  // A shift up to 24 h long plus MIN_REST_HOURS of rest starts at most 2 days before the slot,
  // so the overlap and rest checks are inside this range.
  const streakFrom = addDaysToDateStr(date, -STREAK_RANGE_DAYS);
  const streakTo = addDaysToDateStr(date, STREAK_RANGE_DAYS);
  const earliest = weekStart < streakFrom ? weekStart : streakFrom;
  const latest = weekEnd > streakTo ? weekEnd : streakTo;
  const bounds = restaurantDayBounds(earliest, latest, tz);

  const [employeesRes, shifts, conflictsRes] = await Promise.all([
    supabase.from(EMPLOYEE_LABOR_SOURCE).select(EMPLOYEE_COLUMNS)
      .eq("restaurant_id", restaurantId).eq("is_active", true).order("id").limit(EMPLOYEE_CAP + 1),
    fetchShifts(supabase, restaurantId, bounds.start.toISOString(), bounds.end.toISOString()),
    supabase.rpc("get_slot_conflicts", { p_restaurant_id: restaurantId, p_start: startIso, p_end: endIso }),
  ]);

  const allEmployees = must<CoverageEmployee[]>(employeesRes, "employees");
  const employees = allEmployees.slice(0, EMPLOYEE_CAP);
  const conflictRows = must<SlotConflictRow[]>(conflictsRes, "slot conflicts");

  // Fail closed: a cut list here hides a HARD conflict.
  if (shifts.truncated) {
    return dataLimit(`More than ${MAX_SHIFT_ROWS} shifts start from ${earliest} to ${latest}. The overlap check cannot be complete.`);
  }
  if (conflictRows.length >= MAX_ROWS) {
    return dataLimit(`The conflict check returned ${MAX_ROWS} rows or more. It can be incomplete.`);
  }

  let ranked: ReturnType<typeof rankCoverage>;
  try {
    ranked = rankCoverage({
      slot: { date, startIso, endIso, hours: slotHours },
      tz,
      weekStart,
      weekEnd,
      employees,
      conflicts: conflictRows,
      shifts: shifts.rows,
      filters: { position: parsed.position, area: parsed.area },
    });
  } catch (err) {
    if (!(err instanceof MissingConflictRowError)) throw err;
    // The employee list changed between the two parallel reads.
    console.error("find_coverage: conflict check incomplete", err.message);
    return dataLimit("The conflict check has no row for some employees. Try again.");
  }
  const { candidates, excluded } = ranked;

  const limited: LimitSource[] = allEmployees.length > EMPLOYEE_CAP ? ["employees"] : [];

  const data = fitToLimit({
    tz,
    slot: {
      date: localDate(startIso, tz),
      start: formatInstant(startIso, tz, "HH:mm"),
      end: formatInstant(endIso, tz, "HH:mm"),
      end_date: localDate(endIso, tz),
      hours: round2(slotHours),
      week_start: weekStart,
      week_end: weekEnd,
    },
    rank_order: RANK_ORDER,
    candidates: candidates.slice(0, limit),
    candidates_total: candidates.length,
    excluded,
    excluded_total: excluded.length,
    ...(limited.length > 0
      ? { data_limits: { sources: limited, notes: limited.map((s) => LIMIT_NOTES[s]) } }
      : {}),
  });

  return {
    ok: true,
    data,
    evidence: [
      { table: "employees", summary: `${employees.length} active employees checked` },
      { table: "shifts", summary: `${shifts.rows.length} shifts from ${earliest} to ${latest}` },
      { table: "get_slot_conflicts", summary: `${conflictRows.length} employees checked for time off and availability` },
    ],
  };
}
