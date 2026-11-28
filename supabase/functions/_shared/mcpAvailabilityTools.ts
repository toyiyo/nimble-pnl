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

  if (unavailable) {
    if (args.start !== undefined || args.end !== undefined) {
      return fail("Send start and end, or unavailable: true. Do not send both.");
    }
    return kind === "recurring"
      ? { ok: true, value: { ...key, available: false, start: "00:00", end: "23:59", note } as RecurringInput }
      : { ok: true, value: { ...key, available: false, start: null, end: null, note } as ExceptionInput };
  }

  if (args.start === undefined || args.end === undefined) {
    return fail("Send start and end, or unavailable: true.");
  }
  const start = parseClock(args.start);
  if (!start.ok) return start;
  const end = parseClock(args.end);
  if (!end.ok) return end;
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
  if (!s.ok) return s;
  const endDate = end <= start ? addDays(date, 1) : date;
  const e = exceptionLocalToUtc(endDate, end, tz);
  if (!e.ok) return e;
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

export type ConflictWindow =
  | { available: false }
  | { available: true; start: string; end: string };

export type ShiftConflict = {
  shift_id: string;
  date: string;
  start: string;
  end: string;
  position: string | null;
  status: string | null;
  reason: string;
};

/**
 * Find the shifts that are not inside a local availability window.
 * A shift belongs to its local start date. The check uses the rule of the
 * conflict RPC: wall clock values, and a window with `end <= start` ends on
 * the next day (so a 00:00 end is midnight at the end of the day).
 */
export function shiftConflicts(
  shifts: ConflictShift[],
  window: ConflictWindow,
  tz: string,
): ShiftConflict[] {
  const out: ShiftConflict[] = [];
  for (const shift of shifts) {
    const localStart = formatIn(new Date(shift.start_time), tz, true);
    const localEnd = formatIn(new Date(shift.end_time), tz, true);
    const date = localStart.slice(0, 10);
    let reason: string | null = null;
    if (!window.available) {
      reason = "unavailable on this day";
    } else {
      const winStart = `${date} ${window.start}`;
      const endDate = window.end <= window.start ? addDays(date, 1) : date;
      const winEnd = `${endDate} ${window.end}`;
      if (localStart < winStart) reason = `starts before ${window.start}`;
      else if (localEnd > winEnd) reason = `ends after ${window.end}`;
    }
    if (reason) {
      out.push({
        shift_id: shift.id,
        date,
        start: localStart.slice(11),
        end: localEnd.slice(11),
        position: shift.position,
        status: shift.status,
        reason,
      });
    }
  }
  return out;
}

/**
 * The dates on weekday `dow` from `today` to 27 days later (28 days).
 * A date with an exception goes into `skipped_dates`.
 */
export function recurringTargetDates(
  today: string,
  dow: number,
  exceptionDates: string[],
): { dates: string[]; skipped_dates: { date: string; reason: string }[] } {
  const exceptions = new Set(exceptionDates);
  const dates: string[] = [];
  const skipped_dates: { date: string; reason: string }[] = [];
  for (let i = 0; i < 28; i++) {
    const date = addDays(today, i);
    if (new Date(`${date}T00:00:00Z`).getUTCDay() !== dow) continue;
    if (exceptions.has(date)) {
      skipped_dates.push({ date, reason: "exception on this date has priority" });
    } else {
      dates.push(date);
    }
  }
  return { dates, skipped_dates };
}
