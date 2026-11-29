/**
 * mcpAvailabilityTools.ts
 *
 * MCP tools for employee availability: get_availability,
 * update_availability, and add_availability_exception.
 *
 * Pure section: input parse, the time conversion of exceptions, and the
 * conflict check.
 * Recurring rows store the restaurant wall clock. Exception rows store
 * UTC clock values. The writer uses the rule of the UI converter, but it does
 * not depend on the host zone: an ambiguous time always gets the first
 * occurrence.
 */

import {
  type CapabilityCheckClient,
  hasEditSchedulingCapability,
  hasSchedulingOrPayrollCapability,
} from "./tools-registry.ts";

export type Fail = { ok: false; code: "INVALID_ARGUMENTS"; message: string };

const DAY_NAMES = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];

const CLOCK_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const UTC_CLOCK_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Format an instant in a time zone with Intl. Do not use formatInTimeZone:
 * it gives a wrong hour when the host zone has a gap at that wall time.
 */
const FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = FORMATTERS.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    FORMATTERS.set(tz, f);
  }
  return f;
}

function formatIn(instant: Date, tz: string, withDate: boolean): string {
  const parts = formatterFor(tz).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const clock = `${get("hour")}:${get("minute")}`;
  return withDate ? `${get("year")}-${get("month")}-${get("day")} ${clock}` : clock;
}

/** Offset of `tz` at `instant` in milliseconds (local wall clock minus UTC). */
function offsetMs(instant: Date, tz: string): number {
  const local = formatIn(instant, tz, true);
  const wall = Date.parse(`${local.slice(0, 10)}T${local.slice(11)}:00Z`);
  const utcMinute = Math.floor(instant.getTime() / 60000) * 60000;
  return wall - utcMinute;
}

/**
 * The first instant whose wall clock in `tz` is `date hhmm`, or null when
 * the wall clock does not exist (spring gap). It does not use the host zone.
 */
function zonedToInstant(date: string, hhmm: string, tz: string): Date | null {
  const wall = Date.parse(`${date}T${hhmm}:00Z`);
  const hour = 3600000;
  const offsets = new Set([
    offsetMs(new Date(wall - 12 * hour), tz),
    offsetMs(new Date(wall + 12 * hour), tz),
  ]);
  const target = `${date} ${hhmm}`;
  let first: Date | null = null;
  for (const off of offsets) {
    const candidate = new Date(wall - off);
    if (formatIn(candidate, tz, true) !== target) continue;
    if (!first || candidate.getTime() < first.getTime()) first = candidate;
  }
  return first;
}

function utcClock(instant: Date): string {
  return instant.toISOString().slice(11, 19);
}

function fail(message: string): Fail {
  return { ok: false, code: "INVALID_ARGUMENTS", message };
}

/** Day name (`sunday`..`saturday`) or 0..6. Returns null for other values. */
export function parseDay(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 0 && value <= 6 ? value : null;
  }
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  if (/^[0-6]$/.test(v)) return Number(v);
  const idx = DAY_NAMES.indexOf(v);
  return idx === -1 ? null : idx;
}

/** `HH:MM`, 24-hour, `00:00`..`23:59`. `24:00` is rejected. */
export function parseClock(
  value: unknown,
): { ok: true; value: string } | Fail {
  if (value === "24:00") {
    return fail("24:00 is not a valid time: use 00:00 for midnight.");
  }
  if (typeof value !== "string" || !CLOCK_RE.test(value)) {
    return fail(`Time ${JSON.stringify(value)} must be HH:MM from 00:00 to 23:59.`);
  }
  return { ok: true, value };
}

/** True when the string is a real calendar date `YYYY-MM-DD`. */
export function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export type RecurringInput = {
  day_of_week: number;
  available: boolean;
  start: string;
  end: string;
  note: string | null;
};

export type ExceptionInput = {
  date: string;
  available: boolean;
  start: string | null;
  end: string | null;
  note: string | null;
};

export function parseWriteInput(
  args: Record<string, unknown>,
  kind: "recurring",
): { ok: true; value: RecurringInput } | Fail;
export function parseWriteInput(
  args: Record<string, unknown>,
  kind: "exception",
): { ok: true; value: ExceptionInput } | Fail;
export function parseWriteInput(
  args: Record<string, unknown>,
  kind: "recurring" | "exception",
): { ok: true; value: RecurringInput | ExceptionInput } | Fail {
  const note = typeof args.note === "string" && args.note.trim() !== ""
    ? args.note.trim()
    : null;
  const unavailable = args.unavailable === true;

  let key: { day_of_week: number } | { date: string };
  if (kind === "recurring") {
    const day = parseDay(args.day);
    if (day === null) {
      return fail("day must be sunday..saturday or 0..6.");
    }
    key = { day_of_week: day };
  } else {
    if (!isValidDate(args.date)) {
      return fail("date must be a real calendar date in the format YYYY-MM-DD.");
    }
    key = { date: args.date };
  }

  // A model often sends null for an unused field. Treat null as not sent.
  const sent = (v: unknown) => v !== undefined && v !== null;
  if (unavailable) {
    if (sent(args.start) || sent(args.end)) {
      return fail("Send start and end, or unavailable: true. Do not send both.");
    }
    return kind === "recurring"
      ? { ok: true, value: { ...key, available: false, start: "00:00", end: "23:59", note } as RecurringInput }
      : { ok: true, value: { ...key, available: false, start: null, end: null, note } as ExceptionInput };
  }

  if (!sent(args.start) || !sent(args.end)) {
    return fail("Send start and end, or unavailable: true.");
  }
  const start = parseClock(args.start);
  if (start.ok === false) return start;
  const end = parseClock(args.end);
  if (end.ok === false) return end;
  if (start.value === end.value) {
    return fail("start and end must be different times.");
  }
  return {
    ok: true,
    value: { ...key, available: true, start: start.value, end: end.value, note } as
      | RecurringInput
      | ExceptionInput,
  };
}

/** Add `days` to a `YYYY-MM-DD` date. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Convert a restaurant-local time on `date` to a UTC clock `HH:MM:SS`.
 * The same rule as `localTimeToUtcTime` in src/lib/availabilityTimeUtils.ts
 * with the exception date as the reference. An ambiguous time gets the first
 * occurrence on every host. A time in the spring gap is rejected.
 */
export function exceptionLocalToUtc(
  date: string,
  hhmm: string,
  tz: string,
): { ok: true; utc: string } | Fail {
  const instant = zonedToInstant(date, hhmm, tz);
  if (!instant) {
    return fail(
      `${hhmm} does not exist on ${date} in ${tz}: the clocks move forward at the time change. Pick a different time.`,
    );
  }
  return { ok: true, utc: utcClock(instant) };
}

/**
 * Convert a local exception window to UTC clocks. The end is anchored to
 * `date + 1` when `end <= start` (an overnight window or a `00:00` end).
 */
export function exceptionWindowLocalToUtc(
  date: string,
  start: string,
  end: string,
  tz: string,
): { ok: true; start_utc: string; end_utc: string } | Fail {
  const s = exceptionLocalToUtc(date, start, tz);
  if (s.ok === false) return s;
  const endDate = end <= start ? addDays(date, 1) : date;
  const e = exceptionLocalToUtc(endDate, end, tz);
  if (e.ok === false) return e;
  // On the fall change date, two different local clocks can give the same UTC clock.
  if (s.utc === e.utc) {
    return fail(
      `${start} to ${end} on ${date} gives the same stored time for the start and the end in ${tz}, because the clocks move back. Pick a different time.`,
    );
  }
  // Read-back check: the stored values must read back as the input.
  const back = exceptionUtcToLocal(date, s.utc, e.utc, tz);
  if (!back.ok || back.start !== start || back.end !== end) {
    return fail(
      `${start} to ${end} on ${date} cannot be stored in ${tz}: the clocks change on this date, and the window would read back as a different time. Pick a different time.`,
    );
  }
  return { ok: true, start_utc: s.utc, end_utc: e.utc };
}

function normalizeUtcClock(value: string): string | null {
  const m = UTC_CLOCK_RE.exec(value);
  if (!m) return null;
  return `${m[1]}:${m[2]}:${m[3] ?? "00"}`;
}

/**
 * Canonical reader of an exception. The start is the instant on UTC date
 * D-1, D, or D+1 whose local date is D. When two dates match (the 25-hour
 * fall day), it picks the earliest. The end is the first instant after
 * the start with the stored end clock.
 */
export function exceptionUtcToLocal(
  date: string,
  startUtc: string,
  endUtc: string,
  tz: string,
): { ok: true; start: string; end: string } | { ok: false; data_problem: string } {
  const s = normalizeUtcClock(startUtc);
  const e = normalizeUtcClock(endUtc);
  if (!s || !e) {
    return { ok: false, data_problem: "The stored UTC time is not a valid clock value." };
  }
  let startInstant: Date | null = null;
  for (const offset of [-1, 0, 1]) {
    const candidate = new Date(`${addDays(date, offset)}T${s}Z`);
    if (formatIn(candidate, tz, true).slice(0, 10) === date) {
      startInstant = candidate;
      break;
    }
  }
  if (!startInstant) {
    return { ok: false, data_problem: "The stored start time does not fall on the exception date." };
  }
  const startUtcDate = startInstant.toISOString().slice(0, 10);
  let endInstant = new Date(`${startUtcDate}T${e}Z`);
  if (endInstant.getTime() <= startInstant.getTime()) {
    endInstant = new Date(`${addDays(startUtcDate, 1)}T${e}Z`);
  }
  return {
    ok: true,
    start: formatIn(startInstant, tz, false),
    end: formatIn(endInstant, tz, false),
  };
}

/**
 * The value that the UI shows for a stored UTC clock: the rule of
 * `utcTimeToLocalTime(utc, tz, date)`. It anchors the clock to the exception
 * date, so it is one hour off for an evening window on a time change date.
 */
export function uiShows(date: string, utc: string, tz: string): string | null {
  const c = normalizeUtcClock(utc);
  if (!c) return null;
  return formatIn(new Date(`${date}T${c}Z`), tz, false);
}

export type ConflictShift = {
  id: string;
  start_time: string;
  end_time: string;
  position: string | null;
  status: string | null;
};

export type ShiftConflict = {
  shift_id: string;
  date: string;
  start: string;
  end: string;
  position: string | null;
  status: string | null;
  reason: string;
};

/** An availability flag with local `HH:MM` clocks. */
type LocalWindow = { available: boolean; start: string | null; end: string | null };

/** A recurring row with local clocks. A null clock is a data problem. */
export type DayRow = LocalWindow;

/**
 * The exception of one date with local clocks, as RPC step 3a reads it.
 * An available exception with a null clock has no window check.
 */
export type ExceptionDay = LocalWindow;

/** The availability rows that the conflict check reads, as the conflict RPC reads them. */
export type AvailabilityModel = {
  /** The recurring rows of each weekday (0 = sunday). */
  recurring: Map<number, DayRow[]>;
  /** The exception of each date. The RPC reads one row for each date. */
  exceptions: Map<string, ExceptionDay>;
};

/** One local-date part of a shift. `start` and `end` are `YYYY-MM-DD HH:MM` wall clocks. */
export type ShiftSegment = { date: string; start: string; end: string };

/** The weekday (0 = sunday) of a `YYYY-MM-DD` date. */
function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** The reason a part of a shift is outside a local window, or null when it is inside. */
function windowReason(localStart: string, localEnd: string, date: string, start: string, end: string): string | null {
  const endDate = end <= start ? addDays(date, 1) : date;
  if (localStart < `${date} ${start}`) return `starts before ${start}`;
  if (localEnd > `${endDate} ${end}`) return `ends after ${end}`;
  return null;
}

/** The local start and the local end of a shift, `YYYY-MM-DD HH:MM`. */
function localShift(shift: ConflictShift, tz: string): { localStart: string; localEnd: string } {
  return {
    localStart: formatIn(new Date(shift.start_time), tz, true),
    localEnd: formatIn(new Date(shift.end_time), tz, true),
  };
}

/**
 * Split a shift at local midnight, like step 3 of the conflict RPC.
 * A shift that ends at 00:00 has no part on its end date.
 */
export function shiftSegments(shift: ConflictShift, tz: string): ShiftSegment[] {
  return segmentsOf(localShift(shift, tz));
}

/** The local-date parts of a shift from its local start and local end. */
function segmentsOf({ localStart, localEnd }: { localStart: string; localEnd: string }): ShiftSegment[] {
  const first = localStart.slice(0, 10);
  let last = localEnd.slice(0, 10);
  if (localEnd.slice(11) === "00:00" && localEnd > localStart) last = addDays(last, -1);
  const out: ShiftSegment[] = [];
  for (let date = first; date <= last; date = addDays(date, 1)) {
    const dayStart = `${date} 00:00`;
    const dayEnd = `${addDays(date, 1)} 00:00`;
    out.push({
      date,
      start: localStart > dayStart ? localStart : dayStart,
      end: localEnd < dayEnd ? localEnd : dayEnd,
    });
  }
  return out;
}

/**
 * The end clocks of the overnight windows that spill into the next day: the
 * rule of step 3c of the conflict RPC (`end <= start` and `end <> 00:00`).
 */
export function overnightCarryEnds(
  rows: { start_time_local: string | null; end_time_local: string | null }[],
): string[] {
  const ends: string[] = [];
  for (const row of rows) {
    const start = hhmm(row.start_time_local);
    const end = hhmm(row.end_time_local);
    if (start && end && end <= start && end !== "00:00") ends.push(end);
  }
  return ends;
}

/** The carry ends of the available rows of one weekday. */
function carryEndsOf(rows: DayRow[]): string[] {
  return overnightCarryEnds(
    rows.filter((r) => r.available).map((r) => ({ start_time_local: r.start, end_time_local: r.end })),
  );
}

/**
 * The reason a part of a shift is a conflict, or null. The rule is step 3 of
 * the conflict RPC for one local date:
 * 3a. The exception of the date has priority. An unavailable exception is a
 *     conflict. An available exception needs the part inside its window.
 * 3b. Else the part must be inside one available recurring row of the weekday.
 * 3c. Else an overnight row of the previous weekday can cover the part. This
 *     applies also when the weekday is unavailable.
 * A weekday with no rows and no carry has no conflict.
 */
export function segmentReason(segment: ShiftSegment, model: AvailabilityModel): string | null {
  const exception = model.exceptions.get(segment.date);
  if (exception) {
    if (!exception.available) return "unavailable on this day";
    if (!exception.start || !exception.end) return null;
    return windowReason(segment.start, segment.end, segment.date, exception.start, exception.end);
  }
  const rows = model.recurring.get(weekday(segment.date)) ?? [];
  const reasons = rows.filter((r) => r.available).map((w) =>
    w.start && w.end
      ? windowReason(segment.start, segment.end, segment.date, w.start, w.end)
      : "outside the availability window"
  );
  if (reasons.some((r) => r === null)) return null;
  const carryEnds = carryEndsOf(model.recurring.get((weekday(segment.date) + 6) % 7) ?? []);
  if (carryEnds.some((e) => segment.end <= `${segment.date} ${e}`)) return null;
  return fallbackReason(reasons as string[], carryEnds, rows);
}

/**
 * The reason for a part that no window of step 3b or 3c covers. A failed
 * recurring window comes first, then the latest carry end, then an
 * unavailable row. A weekday with no rows and no carry gives null.
 */
function fallbackReason(reasons: string[], carryEnds: string[], rows: DayRow[]): string | null {
  if (reasons.length > 0) return reasons[0];
  if (carryEnds.length > 0) return `ends after ${carryEnds.reduce((a, b) => (a > b ? a : b))}`;
  if (rows.some((r) => !r.available)) return "unavailable on this day";
  return null;
}

/**
 * Find the shifts that the conflict RPC flags. The function checks only the
 * shifts with a part for which `touches` is true. It checks every part of
 * such a shift against the rows of its own date, and it reports the first
 * part that fails, like the RPC. `date` is the local start date of the shift.
 * When the failing part is on a later date, the reason names that date.
 */
export function shiftConflicts(
  shifts: ConflictShift[],
  tz: string,
  model: AvailabilityModel,
  touches: (segment: ShiftSegment) => boolean,
): ShiftConflict[] {
  const out: ShiftConflict[] = [];
  for (const shift of shifts) {
    const { localStart, localEnd } = localShift(shift, tz);
    const segments = segmentsOf({ localStart, localEnd });
    if (!segments.some(touches)) continue;
    for (const segment of segments) {
      const reason = segmentReason(segment, model);
      if (!reason) continue;
      const date = localStart.slice(0, 10);
      out.push({
        shift_id: shift.id,
        date,
        start: localStart.slice(11),
        end: localEnd.slice(11),
        position: shift.position,
        status: shift.status,
        reason: segment.date === date ? reason : `${reason} (on ${segment.date})`,
      });
      break;
    }
  }
  return out;
}

/**
 * The dates on weekday `dow` from `today` to `days - 1` days later
 * (28 days by default). A date with an exception goes into `skipped_dates`.
 */
export function recurringTargetDates(
  today: string,
  dow: number,
  exceptionDates: string[],
  days = PREVIEW_DAYS,
): { dates: string[]; skipped_dates: { date: string; reason: string }[] } {
  const exceptions = new Set(exceptionDates);
  const dates: string[] = [];
  const skipped_dates: { date: string; reason: string }[] = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(today, i);
    if (weekday(date) !== dow) continue;
    if (exceptions.has(date)) {
      skipped_dates.push({ date, reason: "exception on this date has priority" });
    } else {
      dates.push(date);
    }
  }
  return { dates, skipped_dates };
}

// ---------------------------------------------------------------------------
// Handlers. The client is injected, so the unit tests use a fake client.
// ---------------------------------------------------------------------------

/** The part of the supabase-js client that the handlers use. */
// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AvailabilityClient = { from: (table: string) => any; rpc: (fn: string, args: any) => PromiseLike<any> }; // any: the supabase-js query builder has no narrow type here

// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ToolResult = { ok: boolean; data?: any; error?: { code: string; message: string; [k: string]: unknown } }; // any: each tool returns its own JSON shape

type DbError = { code?: string; message: string } | null;

/**
 * The days of the recurring preview, from today. The shifts that touch a
 * target date can start one day before it. The W+1 check reads one more day.
 */
const PREVIEW_DAYS = 28;
const SHIFT_CAP = 200;
const AVAILABILITY_CAP = 500;

/**
 * The text budget of a read and of a write preview: MAX_TOOL_TEXT_CHARS (40_000 in mcpHandler.ts)
 * minus 2000, as in schedulingContextTool.ts. Do not import mcpHandler.ts:
 * it runs getTools at load time, and that import gives a cycle.
 */
export const READ_TEXT_LIMIT = 38_000;

const HOW_TO_READ =
  "`start`/`end` are the times the employee gave. `stored` is the raw database value. " +
  "`display_mismatch` means the app screen shows a different time than the data holds.";

const RECURRING_COLUMNS =
  "id, employee_id, day_of_week, is_available, start_time_local, end_time_local, start_time, end_time, notes";
const EXCEPTION_COLUMNS = "id, employee_id, date, is_available, start_time, end_time, reason";

const AVAILABILITY_READ_TOOL_NAMES: readonly string[] = ["get_availability"];
const AVAILABILITY_WRITE_TOOL_NAMES: readonly string[] = ["update_availability", "add_availability_exception"];

/** The names of the 2 write tools. The registry adds them to its WRITE_TOOLS. */
export const AVAILABILITY_WRITE_TOOLS: readonly string[] = AVAILABILITY_WRITE_TOOL_NAMES;

const WINDOW_PROPERTIES = {
  start: {
    type: "string",
    description: "Start time, HH:MM, 24-hour, restaurant local time.",
  },
  end: {
    type: "string",
    description:
      "End time, HH:MM, 24-hour, restaurant local time. Use 00:00 for midnight. An end before the start is an overnight window.",
  },
  unavailable: {
    type: "boolean",
    description: "Set true when the employee cannot work. Leave out start and end.",
  },
  note: { type: "string", description: "Optional note." },
  preview: {
    type: "boolean",
    description: "Set true to get the preview, the shift conflicts, and a preview_token. Nothing changes.",
  },
  confirmed: {
    type: "boolean",
    description: "Set true only after the user approves the preview. Send the same arguments and the preview_token.",
  },
  preview_token: {
    type: "string",
    description: "The preview_token from the preview. The confirm fails with STALE_PREVIEW when the data changed.",
  },
};

/** The registry definitions of the 3 tools (shape of ToolDefinition). */
export const AVAILABILITY_TOOL_DEFINITIONS = [
  {
    name: "get_availability",
    description:
      "Get the weekly availability and the date exceptions of employees, with the restaurant time zone and the stored values. Exceptions start from today.",
    parameters: {
      type: "object" as const,
      properties: {
        employee_id: { type: "string", description: "Optional. Get the rows of one employee only." },
      },
    },
  },
  {
    name: "update_availability",
    description:
      "Set the weekly availability of one employee for one day of the week. It replaces the rows of that day. The first step is a preview (preview: true).",
    parameters: {
      type: "object" as const,
      properties: {
        employee_id: { type: "string", description: "The employee id." },
        day: { type: "string", description: "sunday .. saturday, or 0 .. 6." },
        ...WINDOW_PROPERTIES,
      },
      required: ["employee_id", "day"],
    },
  },
  {
    name: "add_availability_exception",
    description:
      "Set the availability of one employee on one date. It replaces the exceptions of that date. The first step is a preview (preview: true).",
    parameters: {
      type: "object" as const,
      properties: {
        employee_id: { type: "string", description: "The employee id." },
        date: { type: "string", format: "date", description: "The date, YYYY-MM-DD, restaurant calendar." },
        ...WINDOW_PROPERTIES,
      },
      required: ["employee_id", "date"],
    },
  },
];

function err(code: string, message: string): ToolResult {
  return { ok: false, error: { code, message } };
}

function employeeNotFound(): ToolResult {
  return err("EMPLOYEE_NOT_FOUND", "The employee is not in this restaurant.");
}

function hhmm(value: unknown): string | null {
  return typeof value === "string" && /^\d{2}:\d{2}/.test(value) ? value.slice(0, 5) : null;
}

function withSeconds(value: string): string {
  return value.length === 5 ? `${value}:00` : value;
}

/** The restaurant-local date `YYYY-MM-DD` of `now`. */
function localDate(now: Date, tz: string): string {
  return formatIn(now, tz, true).slice(0, 10);
}

function dbFail(what: string, error: { message: string }): never {
  throw new Error(`Failed to load ${what}: ${error.message}`);
}

type RecurringRow = {
  id?: string;
  employee_id: string;
  day_of_week: number;
  is_available: boolean;
  start_time_local: string | null;
  end_time_local: string | null;
  start_time?: string | null;
  end_time?: string | null;
  notes: string | null;
};

type ExceptionRow = {
  id?: string;
  employee_id: string;
  date: string;
  is_available: boolean;
  start_time: string | null;
  end_time: string | null;
  reason: string | null;
};

/** Map a recurring row to the read shape: the input clocks, the stored values, and a data problem. */
export function readRecurringRow(row: RecurringRow, employeeName: string | null) {
  const start = hhmm(row.start_time_local);
  const end = hhmm(row.end_time_local);
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out: Record<string, any> = { // any: JSON values; data_problem is added below
    employee_id: row.employee_id,
    employee_name: employeeName,
    day: DAY_NAMES[row.day_of_week] ?? null,
    day_of_week: row.day_of_week,
    available: row.is_available,
    start: row.is_available ? start : null,
    end: row.is_available ? end : null,
    note: row.notes ?? null,
    stored: {
      frame: "local",
      start_time_local: row.start_time_local,
      end_time_local: row.end_time_local,
      start_time_utc_legacy: row.start_time ?? null,
      end_time_utc_legacy: row.end_time ?? null,
    },
  };
  if (row.is_available && (!start || !end)) {
    out.data_problem = "The local start or end time is missing.";
  }
  return out;
}

/** Map an exception row to the read shape: the input clocks, the stored values, the UI value, and a data problem. */
export function readExceptionRow(row: ExceptionRow, tz: string, employeeName: string | null) {
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out: Record<string, any> = { // any: JSON values; ui_shows and data_problem are added below
    employee_id: row.employee_id,
    employee_name: employeeName,
    date: row.date,
    available: row.is_available,
    start: null,
    end: null,
    note: row.reason ?? null,
    stored: { frame: "utc", start_time: row.start_time, end_time: row.end_time },
  };
  const hasStart = row.start_time !== null && row.start_time !== undefined;
  const hasEnd = row.end_time !== null && row.end_time !== undefined;
  if (hasStart !== hasEnd) {
    out.data_problem = "The exception has only one of the two times.";
    return out;
  }
  if (!hasStart) {
    if (row.is_available) out.data_problem = "The exception is available but has no times.";
    return out;
  }
  const read = exceptionUtcToLocal(row.date, row.start_time as string, row.end_time as string, tz);
  if (read.ok === false) {
    out.data_problem = read.data_problem;
    return out;
  }
  out.start = read.start;
  out.end = read.end;
  const ui = {
    start: uiShows(row.date, row.start_time as string, tz),
    end: uiShows(row.date, row.end_time as string, tz),
  };
  if (ui.start !== read.start || ui.end !== read.end) {
    out.ui_shows = ui;
    out.display_mismatch = true;
  }
  return out;
}

async function loadEmployee(
  client: AvailabilityClient,
  restaurantId: string,
  employeeId: unknown,
): Promise<{ id: string; name: string } | null> {
  if (typeof employeeId !== "string" || employeeId === "") return null;
  const res = await client.from("employees").select("id, name")
    .eq("restaurant_id", restaurantId).eq("id", employeeId).maybeSingle();
  if (res.error) dbFail("the employee", res.error);
  return res.data ?? null;
}

/** get_availability: the stored rows, the local windows, and the time zone. */
export async function runGetAvailability(
  args: { employee_id?: unknown },
  restaurantId: string,
  client: AvailabilityClient,
  tz: string,
  now: Date,
): Promise<ToolResult> {
  const today = localDate(now, tz);
  const employeeId = args?.employee_id;
  if (employeeId !== undefined && employeeId !== null && typeof employeeId !== "string") {
    return err("INVALID_ARGUMENTS", "employee_id must be a string.");
  }
  const hasEmployee = typeof employeeId === "string" && employeeId !== "";
  /** Filter the query on the employee when the call gives one. */
  const scopedBy = (column: string) => <Q extends { eq: (c: string, v: unknown) => Q }>(q: Q): Q =>
    hasEmployee ? q.eq(column, employeeId) : q;
  const scoped = scopedBy("employee_id");

  const [employeesRes, recurringRes, exceptionsRes] = await Promise.all([
    scopedBy("id")(client.from("employees").select("id, name").eq("restaurant_id", restaurantId)),
    scoped(client.from("employee_availability")
      .select(RECURRING_COLUMNS)
      .eq("restaurant_id", restaurantId))
      .order("employee_id").order("day_of_week").limit(AVAILABILITY_CAP + 1),
    scoped(client.from("availability_exceptions")
      .select(EXCEPTION_COLUMNS)
      .eq("restaurant_id", restaurantId))
      .gte("date", today).order("date").limit(AVAILABILITY_CAP + 1),
  ]);
  if (employeesRes.error) dbFail("employees", employeesRes.error);
  if (recurringRes.error) dbFail("availability", recurringRes.error);
  if (exceptionsRes.error) dbFail("availability exceptions", exceptionsRes.error);

  const names = new Map<string, string>(
    ((employeesRes.data ?? []) as { id: string; name: string }[]).map((e) => [e.id, e.name]),
  );
  const recurringAll = (recurringRes.data ?? []) as RecurringRow[];
  const exceptionAll = (exceptionsRes.data ?? []) as ExceptionRow[];
  const recurringRows = recurringAll.slice(0, AVAILABILITY_CAP);
  const exceptionRows = exceptionAll.slice(0, AVAILABILITY_CAP);
  const payload = {
    tz,
    how_to_read: HOW_TO_READ,
    exceptions_from: today,
    recurring: recurringRows.map((r) => readRecurringRow(r, names.get(r.employee_id) ?? null)),
    exceptions: exceptionRows.map((r) => readExceptionRow(r, tz, names.get(r.employee_id) ?? null)),
    truncated: recurringAll.length > AVAILABILITY_CAP || exceptionAll.length > AVAILABILITY_CAP,
  };
  const capOmitted = {
    recurring: recurringAll.length - recurringRows.length,
    exceptions: exceptionAll.length - exceptionRows.length,
  };
  return { ok: true, data: fitReadToLimit(payload, READ_TEXT_LIMIT, capOmitted) };
}

/** The largest count in [0, max] for which `ok` is true, or 0. */
function largest(max: number, ok: (n: number) => boolean): number {
  let lo = 0;
  let hi = max;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ok(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The count of rows that a read leaves out, per list. */
export type OmittedRows = { recurring: number; exceptions: number };

/**
 * Keep the read under the MCP text limit, so the JSON stays valid.
 * Cut the exceptions first, then the recurring rows, and set `truncated`.
 * A binary search keeps the largest row count that fits. The size check
 * includes `omitted_rows`. `omitted_rows` also counts the rows that the
 * AVAILABILITY_CAP slice cut (`capOmitted`).
 */
export function fitReadToLimit<T extends { recurring: unknown[]; exceptions: unknown[]; truncated: boolean }>(
  payload: T,
  limit: number,
  capOmitted: OmittedRows = { recurring: 0, exceptions: 0 },
): T & { omitted_rows?: OmittedRows } {
  const hasCapCut = capOmitted.recurring > 0 || capOmitted.exceptions > 0;
  const build = (recurringCount: number, exceptionCount: number) => {
    const omitted_rows = {
      recurring: capOmitted.recurring + payload.recurring.length - recurringCount,
      exceptions: capOmitted.exceptions + payload.exceptions.length - exceptionCount,
    };
    const cut = recurringCount < payload.recurring.length || exceptionCount < payload.exceptions.length;
    if (!cut && !hasCapCut) return payload;
    return {
      ...payload,
      recurring: payload.recurring.slice(0, recurringCount),
      exceptions: payload.exceptions.slice(0, exceptionCount),
      truncated: payload.truncated || cut,
      omitted_rows,
    };
  };
  const fits = (r: number, e: number) => JSON.stringify(build(r, e)).length < limit;
  const recurringMax = payload.recurring.length;
  if (fits(recurringMax, payload.exceptions.length)) return build(recurringMax, payload.exceptions.length);
  const exceptionCount = largest(payload.exceptions.length, (n) => fits(recurringMax, n));
  if (fits(recurringMax, exceptionCount)) return build(recurringMax, exceptionCount);
  const recurringCount = largest(recurringMax, (n) => fits(n, 0));
  return build(recurringCount, 0);
}

/** The note length that a shortened preview keeps. */
const PREVIEW_NOTE_CHARS = 500;

/** The parts that a shortened write preview leaves out or shortens. */
export type OmittedPreviewDetails = {
  notes_shortened: number;
  conflicting_shifts: number;
  skipped_dates: number;
  before_rows: number;
};

type NoteRow = { note?: unknown };
type WritePreview = {
  change: { before: NoteRow[]; after: NoteRow };
  conflicting_shifts: unknown[];
  skipped_dates?: unknown[];
  preview_token: string;
  message: string;
};

/**
 * Keep a write preview under the MCP text limit, so the JSON stays valid and
 * the preview_token stays in it. The shortened preview puts preview_token
 * first. It shortens long notes first. Then it cuts the conflict list, the
 * skipped dates, and the before rows. `omitted_preview_details` counts each cut.
 */
export function fitPreviewToLimit<T extends WritePreview>(
  data: T,
  limit: number,
): T & { preview_truncated?: true; omitted_preview_details?: OmittedPreviewDetails } {
  if (JSON.stringify(data).length < limit) return data;
  let notesShortened = 0;
  const shorten = <R extends NoteRow>(row: R): R => {
    if (typeof row.note !== "string" || row.note.length <= PREVIEW_NOTE_CHARS) return row;
    notesShortened++;
    return { ...row, note: `${row.note.slice(0, PREVIEW_NOTE_CHARS)}…` };
  };
  const before = data.change.before.map(shorten);
  const after = shorten(data.change.after);
  const skipped = data.skipped_dates ?? [];
  const build = (shiftCount: number, skippedCount: number, beforeCount: number) => ({
    preview_token: data.preview_token,
    message: data.message,
    preview_truncated: true as const,
    omitted_preview_details: {
      notes_shortened: notesShortened,
      conflicting_shifts: data.conflicting_shifts.length - shiftCount,
      skipped_dates: skipped.length - skippedCount,
      before_rows: before.length - beforeCount,
    },
    ...data,
    change: { ...data.change, before: before.slice(0, beforeCount), after },
    conflicting_shifts: data.conflicting_shifts.slice(0, shiftCount),
    ...(data.skipped_dates ? { skipped_dates: skipped.slice(0, skippedCount) } : {}),
  });
  const fits = (s: number, k: number, b: number) => JSON.stringify(build(s, k, b)).length < limit;
  const shiftMax = data.conflicting_shifts.length;
  if (fits(shiftMax, skipped.length, before.length)) return build(shiftMax, skipped.length, before.length);
  const shiftCount = largest(shiftMax, (n) => fits(n, skipped.length, before.length));
  if (fits(shiftCount, skipped.length, before.length)) return build(shiftCount, skipped.length, before.length);
  const skippedCount = largest(skipped.length, (n) => fits(0, n, before.length));
  if (fits(0, skippedCount, before.length)) return build(0, skippedCount, before.length);
  return build(0, 0, largest(before.length, (n) => fits(0, 0, n)));
}

/**
 * Read the shifts of an employee that start near `fromDate` to `toDate`
 * (local dates). The UTC range is one day wider on each side. The caller
 * picks the shifts by their local parts.
 */
async function loadShifts(
  client: AvailabilityClient,
  restaurantId: string,
  employeeId: string,
  fromDate: string,
  toDate: string,
): Promise<{ shifts: ConflictShift[]; capped: boolean }> {
  const res = await client.from("shifts")
    .select("id, start_time, end_time, position, status")
    .eq("restaurant_id", restaurantId).eq("employee_id", employeeId)
    .neq("status", "cancelled")
    .gte("start_time", `${addDays(fromDate, -1)}T00:00:00Z`)
    .lt("start_time", `${addDays(toDate, 2)}T00:00:00Z`)
    .order("start_time").limit(SHIFT_CAP + 1);
  if (res.error) dbFail("shifts", res.error);
  const rows = (res.data ?? []) as ConflictShift[];
  return { shifts: rows.slice(0, SHIFT_CAP), capped: rows.length > SHIFT_CAP };
}

/** Read all recurring rows of an employee, ordered by weekday and id. */
async function loadRecurringRows(
  client: AvailabilityClient,
  restaurantId: string,
  employeeId: string,
): Promise<RecurringRow[]> {
  const res = await client.from("employee_availability")
    .select(RECURRING_COLUMNS)
    .eq("restaurant_id", restaurantId).eq("employee_id", employeeId)
    .order("day_of_week").order("id");
  if (res.error) dbFail("availability", res.error);
  return (res.data ?? []) as RecurringRow[];
}

/** Read the exceptions of an employee from `fromDate` to `toDate` (both included), ordered by date and id. */
async function loadExceptionRows(
  client: AvailabilityClient,
  restaurantId: string,
  employeeId: string,
  fromDate: string,
  toDate: string,
): Promise<ExceptionRow[]> {
  const res = await client.from("availability_exceptions")
    .select(EXCEPTION_COLUMNS)
    .eq("restaurant_id", restaurantId).eq("employee_id", employeeId)
    .gte("date", fromDate).lte("date", toDate)
    .order("date").order("id");
  if (res.error) dbFail("availability exceptions", res.error);
  return (res.data ?? []) as ExceptionRow[];
}

/** The local clocks of recurring rows. */
function dayRowsOf(rows: RecurringRow[]): DayRow[] {
  return rows.map(toDayRow);
}

/** The local clocks of one recurring row. */
function toDayRow(r: RecurringRow): DayRow {
  return { available: r.is_available, start: hhmm(r.start_time_local), end: hhmm(r.end_time_local) };
}

/** Group recurring rows by weekday. */
function dayRowsByWeekday(rows: RecurringRow[]): Map<number, DayRow[]> {
  const out = new Map<number, DayRow[]>();
  for (const row of rows) {
    const list = out.get(row.day_of_week) ?? [];
    list.push(toDayRow(row));
    out.set(row.day_of_week, list);
  }
  return out;
}

/**
 * An exception as RPC step 3a reads it. The RPC anchors each stored UTC clock
 * to the exception date, so on a time change date the window can differ from
 * the input by one hour. A null clock gives no window check.
 */
function exceptionDay(
  date: string,
  available: boolean,
  startUtc: string | null,
  endUtc: string | null,
  tz: string,
): ExceptionDay {
  if (!available) return { available: false, start: null, end: null };
  return {
    available: true,
    start: startUtc ? uiShows(date, startUtc, tz) : null,
    end: endUtc ? uiShows(date, endUtc, tz) : null,
  };
}

/** The exception of each date. The rows come ordered by date and id, and the first row of a date wins. */
function exceptionDays(rows: ExceptionRow[], tz: string): Map<string, ExceptionDay> {
  const out = new Map<string, ExceptionDay>();
  for (const row of rows) {
    if (out.has(row.date)) continue;
    out.set(row.date, exceptionDay(row.date, row.is_available, row.start_time, row.end_time, tz));
  }
  return out;
}

function confirmFlags(args: Record<string, unknown>):
  | { mode: "preview" }
  | { mode: "confirm"; token: string }
  | ToolResult {
  if (args.confirmed === true) {
    if (typeof args.preview_token !== "string" || args.preview_token === "") {
      return err("INVALID_ARGUMENTS", "A confirm needs the preview_token of the preview. Run the preview first.");
    }
    return { mode: "confirm", token: args.preview_token };
  }
  return { mode: "preview" };
}

type WriteRequest = {
  flags: { mode: "preview" } | { mode: "confirm"; token: string };
  employeeId: string;
};

/** Check the confirm flags and employee_id of a write call. */
function parseWriteRequest(args: Record<string, unknown>): WriteRequest | ToolResult {
  const flags = confirmFlags(args);
  if ("ok" in flags) return flags;
  const employeeId = args.employee_id;
  if (typeof employeeId !== "string" || employeeId === "") {
    return err("INVALID_ARGUMENTS", "employee_id is required.");
  }
  return { flags, employeeId };
}

/** The shifts_capped field of a preview, or no field when the shift read is complete. */
function shiftsCappedField(capped: boolean): { shifts_capped?: string } {
  return capped ? { shifts_capped: `Only the first ${SHIFT_CAP} shifts were checked.` } : {};
}

function mapWriteError(error: { code?: string; message: string }): ToolResult | null {
  switch (error.code) {
    case "PT409":
      return err(
        "STALE_PREVIEW",
        "The availability changed after the preview. Run the preview again, show it to the user, and confirm with the new preview_token.",
      );
    case "42501":
      return { ok: false, error: { code: "TOOL_PERMISSION_DENIED", message: "You don't have permission to change availability.", required_capability: "edit:scheduling" } };
    case "23503":
      return employeeNotFound();
    case "PT422":
      return err("INVALID_ARGUMENTS", error.message);
    default:
      return null;
  }
}

/**
 * Call a write RPC. Retry one time on a deadlock (40P01).
 * A known error code gives a ToolResult. Other errors throw `failure: message`.
 */
async function callWrite(
  client: AvailabilityClient,
  fn: string,
  params: Record<string, unknown>,
  failure: string,
): Promise<{ data: unknown } | ToolResult> {
  let res: { data: unknown; error: DbError } = await client.rpc(fn, params);
  if (res.error?.code === "40P01") res = await client.rpc(fn, params);
  if (res.error) {
    const mapped = mapWriteError(res.error);
    if (mapped) return mapped;
    throw new Error(`${failure}: ${res.error.message}`);
  }
  return { data: res.data };
}

/** Get the preview token. A known error code gives a ToolResult. */
async function writeToken(
  client: AvailabilityClient,
  params: Record<string, unknown>,
): Promise<{ token: string } | ToolResult> {
  const res = await client.rpc("availability_write_token", params);
  if (res.error) {
    const mapped = mapWriteError(res.error);
    if (mapped) return mapped;
    dbFail("the preview token", res.error);
  }
  return { token: String(res.data) };
}

const CONFIRM_MESSAGE = "Confirm with confirmed: true and the same preview_token.";

/**
 * The employee name for a confirm result. The write is already committed, so
 * a failed read gives a null name and not an error.
 */
function employeeAfterWrite(
  client: AvailabilityClient,
  restaurantId: string,
  employeeId: string,
): Promise<{ id: string; name: string } | null> {
  return loadEmployee(client, restaurantId, employeeId).catch(() => null);
}

/** update_availability: set the recurring window of one weekday. */
export async function runUpdateAvailability(
  args: Record<string, unknown>,
  restaurantId: string,
  client: AvailabilityClient,
  tz: string,
  now: Date,
): Promise<ToolResult> {
  const parsed = parseWriteInput(args ?? {}, "recurring");
  if (parsed.ok === false) return err(parsed.code, parsed.message);
  const request = parseWriteRequest(args ?? {});
  if ("ok" in request) return request;
  const { flags, employeeId } = request;
  const input = parsed.value;

  if (flags.mode === "confirm") {
    const [employee, res] = await Promise.all([
      employeeAfterWrite(client, restaurantId, employeeId),
      callWrite(client, "mcp_set_recurring_availability", {
        p_restaurant_id: restaurantId,
        p_employee_id: employeeId,
        p_day_of_week: input.day_of_week,
        p_is_available: input.available,
        p_start_local: input.start,
        p_end_local: input.end,
        p_note: input.note,
        p_token: flags.token,
      }, "Failed to update availability"),
    ]);
    if ("ok" in res) return res;
    return {
      ok: true,
      data: {
        action: "update_availability",
        confirmed: true,
        tz,
        row: readRecurringRow(res.data as RecurringRow, employee?.name ?? null),
      },
    };
  }

  // Get the token before the reads. A write to the rows of weekday W after the
  // token then makes the confirm fail with STALE_PREVIEW. A token after the
  // reads can hash W rows that the preview did not show. The token hashes only
  // the W rows. A change to other weekdays or to exceptions does not stale it.
  const tokenRes = await writeToken(client, {
    p_restaurant_id: restaurantId,
    p_employee_id: employeeId,
    p_kind: "recurring",
    p_day_of_week: input.day_of_week,
    p_date: null,
    p_is_available: input.available,
    p_start: input.start,
    p_end: input.end,
    p_note: input.note,
  });
  if ("ok" in tokenRes) return tokenRes;

  const today = localDate(now, tz);
  const day = input.day_of_week;
  const nextDay = (day + 1) % 7;
  // The shifts that touch a target date can start on the day before it and
  // end on the day after it. Read the exceptions of those dates too.
  const [employee, recurringRes, exceptionsRes, shiftRes] = await Promise.all([
    loadEmployee(client, restaurantId, employeeId),
    loadRecurringRows(client, restaurantId, employeeId),
    loadExceptionRows(client, restaurantId, employeeId, addDays(today, -1), addDays(today, PREVIEW_DAYS + 1)),
    loadShifts(client, restaurantId, employeeId, addDays(today, -1), addDays(today, PREVIEW_DAYS)),
  ]);
  if (!employee) return employeeNotFound();

  const beforeRows = recurringRes.filter((r) => r.day_of_week === day);
  // Evaluate with the new row for weekday W and the stored rows for the other days.
  const model: AvailabilityModel = {
    recurring: dayRowsByWeekday(recurringRes.filter((r) => r.day_of_week !== day)),
    exceptions: exceptionDays(exceptionsRes, tz),
  };
  const newRow: DayRow = { available: input.available, start: input.start, end: input.end };
  model.recurring.set(day, [newRow]);

  const exceptionDates = [...model.exceptions.keys()];
  const target = recurringTargetDates(today, day, exceptionDates);
  const wDates = new Set(target.dates);
  // RPC step 3c: the overnight row of W covers the early hours of W+1. Check
  // the W+1 parts that start before the old or the new overnight end of W.
  // The W+1 range is one day longer, so the day after the last W date is in it.
  const checkEnds = [...new Set([...carryEndsOf(dayRowsOf(beforeRows)), ...carryEndsOf([newRow])])];
  const next = checkEnds.length > 0
    ? recurringTargetDates(today, nextDay, exceptionDates, PREVIEW_DAYS + 1)
    : { dates: [], skipped_dates: [] };
  const nextDates = new Set(next.dates);
  const touches = (s: ShiftSegment) =>
    wDates.has(s.date) || (nextDates.has(s.date) && checkEnds.some((e) => s.start < `${s.date} ${e}`));
  const conflicts = shiftConflicts(shiftRes.shifts, tz, model, touches);
  const skippedDates = [...target.skipped_dates, ...next.skipped_dates]
    .sort((x, y) => x.date.localeCompare(y.date));

  return {
    ok: true,
    data: fitPreviewToLimit({
      action: "update_availability",
      preview: true,
      change: {
        employee: employee.name,
        day: DAY_NAMES[day],
        before: beforeRows.map((r) => readRecurringRow(r, employee.name)),
        after: { available: input.available, start: input.available ? input.start : null, end: input.available ? input.end : null, note: input.note },
      },
      tz,
      stored_after: { start_time_local: withSeconds(input.start), end_time_local: withSeconds(input.end) },
      conflicting_shifts: conflicts,
      skipped_dates: skippedDates,
      ...shiftsCappedField(shiftRes.capped),
      preview_token: tokenRes.token,
      message: CONFIRM_MESSAGE,
    }, READ_TEXT_LIMIT),
  };
}

/** True when the local clock `local` on `date` occurs two times (the fall change). */
function isAmbiguous(date: string, local: string, tz: string): boolean {
  const first = zonedToInstant(date, local, tz);
  if (!first) return false;
  const later = new Date(first.getTime() + 3600000);
  return formatIn(later, tz, true) === `${date} ${local}`;
}

/** add_availability_exception: set the window of one date. */
export async function runAddAvailabilityException(
  args: Record<string, unknown>,
  restaurantId: string,
  client: AvailabilityClient,
  tz: string,
): Promise<ToolResult> {
  const parsed = parseWriteInput(args ?? {}, "exception");
  if (parsed.ok === false) return err(parsed.code, parsed.message);
  const request = parseWriteRequest(args ?? {});
  if ("ok" in request) return request;
  const { flags, employeeId } = request;
  const input = parsed.value;

  let startUtc: string | null = null;
  let endUtc: string | null = null;
  const notes: string[] = [];
  if (input.available && input.start && input.end) {
    const conv = exceptionWindowLocalToUtc(input.date, input.start, input.end, tz);
    if (conv.ok === false) return err(conv.code, conv.message);
    startUtc = conv.start_utc;
    endUtc = conv.end_utc;
    const endDate = input.end <= input.start ? addDays(input.date, 1) : input.date;
    if (isAmbiguous(input.date, input.start, tz) || isAmbiguous(endDate, input.end, tz)) {
      notes.push("This time occurs two times on this date (the clocks move back). The stored value uses the first occurrence.");
    }
  }

  if (flags.mode === "confirm") {
    const [employee, res] = await Promise.all([
      employeeAfterWrite(client, restaurantId, employeeId),
      callWrite(client, "mcp_set_availability_exception", {
        p_restaurant_id: restaurantId,
        p_employee_id: employeeId,
        p_date: input.date,
        p_is_available: input.available,
        p_start_local: input.start,
        p_end_local: input.end,
        p_start_utc: startUtc,
        p_end_utc: endUtc,
        p_note: input.note,
        p_token: flags.token,
      }, "Failed to add the availability exception"),
    ]);
    if ("ok" in res) return res;
    return {
      ok: true,
      data: {
        action: "add_availability_exception",
        confirmed: true,
        tz,
        row: readExceptionRow(res.data as ExceptionRow, tz, employee?.name ?? null),
      },
    };
  }

  // Get the token before the reads. A write to the exception of the date after
  // the token then makes the confirm fail with STALE_PREVIEW. The token hashes
  // only the rows of this date.
  const tokenRes = await writeToken(client, {
    p_restaurant_id: restaurantId,
    p_employee_id: employeeId,
    p_kind: "exception",
    p_day_of_week: null,
    p_date: input.date,
    p_is_available: input.available,
    p_start: input.start,
    p_end: input.end,
    p_note: input.note,
    p_start_utc: startUtc,
    p_end_utc: endUtc,
  });
  if ("ok" in tokenRes) return tokenRes;

  const date = input.date;
  // A shift that touches the date can start on the day before it and end on
  // the day after it. Read the rows of those dates too.
  const [employee, recurringRes, exceptionsRes, shiftRes] = await Promise.all([
    loadEmployee(client, restaurantId, employeeId),
    loadRecurringRows(client, restaurantId, employeeId),
    loadExceptionRows(client, restaurantId, employeeId, addDays(date, -2), addDays(date, 2)),
    loadShifts(client, restaurantId, employeeId, addDays(date, -1), date),
  ]);
  if (!employee) return employeeNotFound();

  const beforeRows = exceptionsRes.filter((r) => r.date === date);
  // Evaluate with the new exception for the date and the stored rows for the other dates.
  const model: AvailabilityModel = {
    recurring: dayRowsByWeekday(recurringRes),
    exceptions: exceptionDays(exceptionsRes.filter((r) => r.date !== date), tz),
  };
  const newDay = exceptionDay(date, input.available, startUtc, endUtc, tz);
  model.exceptions.set(date, newDay);
  if (newDay.available && (newDay.start !== input.start || newDay.end !== input.end)) {
    notes.push(
      `The clocks change on this date. The shift conflict check reads this exception as ${newDay.start} to ${newDay.end}, so the preview uses that window.`,
    );
  }
  const conflicts = shiftConflicts(shiftRes.shifts, tz, model, (s) => s.date === date);

  return {
    ok: true,
    data: fitPreviewToLimit({
      action: "add_availability_exception",
      preview: true,
      change: {
        employee: employee.name,
        date: input.date,
        before: beforeRows.map((r) => readExceptionRow(r, tz, employee.name)),
        after: { available: input.available, start: input.start, end: input.end, note: input.note },
      },
      tz,
      stored_after: { start_time: startUtc, end_time: endUtc },
      conflicting_shifts: conflicts,
      ...(notes.length ? { notes } : {}),
      ...shiftsCappedField(shiftRes.capped),
      preview_token: tokenRes.token,
      message: CONFIRM_MESSAGE,
    }, READ_TEXT_LIMIT),
  };
}

/** True for the 3 availability tool names. */
export function isAvailabilityTool(name: string): boolean {
  return AVAILABILITY_READ_TOOL_NAMES.includes(name) || AVAILABILITY_WRITE_TOOL_NAMES.includes(name);
}

/**
 * The gate of the availability tools. get_availability needs view:scheduling or
 * view:payroll. The 2 writes need edit:scheduling. Other names get false.
 */
export async function canUseAvailabilityTool(
  name: string,
  restaurantId: string,
  client: CapabilityCheckClient,
): Promise<boolean> {
  if (AVAILABILITY_READ_TOOL_NAMES.includes(name)) return hasSchedulingOrPayrollCapability(restaurantId, client);
  if (AVAILABILITY_WRITE_TOOL_NAMES.includes(name)) return hasEditSchedulingCapability(restaurantId, client);
  return false;
}

/** Route one of the 3 tool names to its handler. */
export function runAvailabilityTool(
  name: string,
  args: Record<string, unknown>,
  restaurantId: string,
  client: AvailabilityClient,
  tz: string,
  now: Date,
): Promise<ToolResult> {
  switch (name) {
    case "get_availability":
      return runGetAvailability(args, restaurantId, client, tz, now);
    case "update_availability":
      return runUpdateAvailability(args, restaurantId, client, tz, now);
    case "add_availability_exception":
      return runAddAvailabilityException(args, restaurantId, client, tz);
    default:
      return Promise.resolve(err("UNKNOWN_TOOL", `${name} is not an availability tool.`));
  }
}
