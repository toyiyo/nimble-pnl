/**
 * The week template planner: one plan for the MCP and the app.
 * Design: docs/superpowers/specs/2026-11-28-mcp-week-template-tools-design.md section 3.1.
 *
 * `planWeek` is pure. It has no I/O. It returns the dry run: the operations
 * and the expected state for `apply_week_template_plan`, plus the skips,
 * the flags and the notify list for the review.
 *
 * Do not import an `mcp*.ts` file, `tools-registry.ts`, an `npm:` or `jsr:`
 * specifier, or a URL module here, and do not use the Deno global. The app
 * bundles this file.
 * `tests/unit/weekTemplatePlan.test.ts` checks the import list.
 */

import { chunk, fetchAllKeyset, fromTable } from './labor/loaderQuery.ts';
import { addDaysToDateStr, firstInstantOfDay, parseWallClock, toBusinessDay } from './labor/restaurantClock.ts';

export const DAYS_PER_WEEK = 7;
export const STORED_TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One element of `schedule_plan_templates.shifts`. */
export interface TemplateSnapshot {
  day_offset: number;
  start_time: string;
  end_time: string;
  break_duration: number;
  position: string;
  employee_id: string;
  employee_name: string;
  notes: string | null;
}

/** One `shifts` row of the read range. `updated_at` and `created_at` are raw server strings, or null on a legacy row. */
export interface PlanShift {
  id: string;
  employee_id: string;
  start_time: string;
  end_time: string;
  break_duration: number | null;
  position: string | null;
  notes: string | null;
  status: string;
  locked: boolean;
  is_published: boolean;
  created_at: string | null;
  updated_at: string | null;
}

/** One approved time-off request. The dates are restaurant-local and inclusive. */
export interface PlanTimeOff {
  id: string;
  employee_id: string;
  start_date: string;
  end_date: string;
  updated_at: string;
}

export interface PlanEmployee {
  id: string;
  name: string;
  is_active: boolean;
}

/**
 * One entry of `schedule_template_applications.written`: the edit tuple of a
 * shift as the apply stored it. The timestamps are raw server strings.
 */
export interface WrittenEntry {
  id: string;
  start_time: string;
  end_time: string;
  break_duration: number | null;
  position: string | null;
  notes: string | null;
}

/** The latest `schedule_template_applications` row of the week, whatever the template. */
export interface LastApply {
  applied_at: string;
  slots: string[];
  /** The inserted, changed and kept-equal shifts of that apply. */
  written: WrittenEntry[];
}

export type PlanMode = 'replace' | 'fill_gaps';

export interface WeekPlanInput {
  monday: string;
  tz: string;
  /** `merge` is an alias of `fill_gaps`. */
  mode: PlanMode | 'merge';
  timeOff: 'skip' | 'trade';
  template: TemplateSnapshot[];
  /**
   * Every shift that overlaps [week start - 1 day, week end + 1 day] and
   * starts at or after week start - 2 days, all statuses.
   */
  shifts: PlanShift[];
  punchedShiftIds: string[];
  /** Shifts with a trade in `open` or `pending_approval`. */
  tradedShiftIds: string[];
  /** Approved time off that touches the week. */
  timeOffs: PlanTimeOff[];
  employees: PlanEmployee[];
  lastApply: LastApply | null;
}

export type SkipReason =
  | 'employee_inactive'
  | 'locked'
  | 'has_punch'
  | 'in_trade'
  | 'overlaps_existing_shift'
  | 'time_off'
  | 'dst_no_length';

export interface ChangeOp {
  id: string;
  start_time: string;
  end_time: string;
  break_duration: number;
  position: string;
  notes: string | null;
}

export interface InsertOp {
  employee_id: string;
  start_time: string;
  end_time: string;
  break_duration: number;
  position: string;
  notes: string | null;
  post_for_trade: boolean;
}

export interface PlanOperations {
  delete: string[];
  change: ChangeOp[];
  insert: InsertOp[];
  slots: string[];
  /** The equal live shifts that the apply keeps. The executor writes their tuples to `written`. */
  keep: string[];
}

export interface PlanExpected {
  shifts: Array<{ id: string; updated_at: string }>;
  time_off: Array<{ id: string; updated_at: string }>;
  employees: Array<{ id: string; is_active: boolean }>;
}

export interface AddView {
  index: number;
  employee_id: string;
  employee_name: string;
  day: string;
  start_time: string;
  end_time: string;
  position: string;
  post_for_trade: boolean;
}

export interface ShiftView {
  shift_id: string;
  employee_id: string;
  employee_name: string;
  day: string;
  start_time: string;
  end_time: string;
}

export interface ChangeView extends ShiftView {
  index: number;
  to: { start_time: string; end_time: string; break_duration: number; position: string; notes: string | null };
}

export interface SkipView {
  index: number;
  employee_id: string;
  employee_name: string;
  day: string;
  reason: SkipReason;
  shift_id?: string;
}

export interface FlagView {
  shift_id?: string;
  employee_id: string;
  employee_name: string;
  day: string;
  start_time: string;
  end_time: string;
}

export interface WeekPlan {
  mode: PlanMode;
  operations: PlanOperations;
  expected: PlanExpected;
  add: AddView[];
  change: ChangeView[];
  delete: ShiftView[];
  skip: SkipView[];
  flags: {
    edited_after_apply: FlagView[];
    time_off_cover: FlagView[];
    deleted_day: FlagView[];
  };
  notify: Array<{ employee_id: string; employee_name: string }>;
  holiday_hours: 'not_tracked';
  last_apply: { applied_at: string } | null;
}

// ---------------------------------------------------------------------------
// Time math (moved from mcpWeekTemplateTools.ts)
// ---------------------------------------------------------------------------

interface StoredTime {
  hhmm: string;
  seconds: number;
  sortKey: string;
}

function parseStoredTime(time: string): StoredTime | null {
  const match = STORED_TIME_RE.exec(time);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59 || Number(match[3] ?? 0) > 59) return null;
  const [, hh, mm, ss = '00'] = match;
  return { hhmm: `${hh}:${mm}`, seconds: Number(ss), sortKey: `${hh}:${mm}:${ss}` };
}

function toInstant(day: string, time: StoredTime, tz: string): Date {
  return new Date(Date.parse(parseWallClock(`${day}T${time.hhmm}`, tz)) + time.seconds * 1000);
}

export type TemplateEntryInstants =
  | { kind: 'ok'; day: string; start_time: string; end_time: string }
  | { kind: 'dst_no_length'; day: string }
  | { kind: 'bad_day' }
  | { kind: 'invalid_time' };

/**
 * The instants of one template entry in the week that starts on `monday`, in
 * `tz`. An end at or before the start ends on the next day. A DST gap or
 * repeat resolves like Postgres `AT TIME ZONE` (`parseWallClock`).
 */
export function buildTemplateEntry(snap: TemplateSnapshot, monday: string, tz: string): TemplateEntryInstants {
  if (!Number.isInteger(snap.day_offset) || snap.day_offset < 0 || snap.day_offset >= DAYS_PER_WEEK) {
    return { kind: 'bad_day' };
  }
  const start = parseStoredTime(String(snap.start_time));
  const end = parseStoredTime(String(snap.end_time));
  if (!start || !end) return { kind: 'invalid_time' };
  const day = addDaysToDateStr(monday, snap.day_offset);
  const endDay = end.sortKey <= start.sortKey ? addDaysToDateStr(day, 1) : day;
  const startAt = toInstant(day, start, tz);
  const endAt = toInstant(endDay, end, tz);
  if (endAt <= startAt) return { kind: 'dst_no_length', day };
  return { kind: 'ok', day, start_time: startAt.toISOString(), end_time: endAt.toISOString() };
}

/** The restaurant week of `monday`: the first instant of Monday to the last ms before the next Monday. */
export function templateWeekBounds(monday: string, tz: string): { start: string; end: string } {
  return {
    start: firstInstantOfDay(monday, tz).toISOString(),
    end: new Date(firstInstantOfDay(addDaysToDateStr(monday, DAYS_PER_WEEK), tz).getTime() - 1).toISOString(),
  };
}

const TS_RE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

/**
 * Compares two server timestamps with microsecond precision. A JS `Date`
 * keeps milliseconds only, so it cannot compare `updated_at` values.
 */
export function compareTimestamps(a: string, b: string): -1 | 0 | 1 {
  const pa = timestampParts(a);
  const pb = timestampParts(b);
  if (pa.ms !== pb.ms) return pa.ms < pb.ms ? -1 : 1;
  if (pa.micros !== pb.micros) return pa.micros < pb.micros ? -1 : 1;
  return 0;
}

function timestampParts(value: string): { ms: number; micros: number } {
  const match = TS_RE.exec(value.trim());
  if (!match) {
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) throw new Error(`Invalid timestamp: ${value}`);
    return { ms: parsed, micros: 0 };
  }
  const [, date, time, frac = '', zone = 'Z'] = match;
  let offset = zone.toUpperCase();
  if (offset !== 'Z') {
    const digits = offset.slice(1).replace(':', '');
    offset = `${offset[0]}${digits.slice(0, 2)}:${digits.slice(2, 4) || '00'}`;
  }
  const seconds = Date.parse(`${date}T${time}${offset}`);
  if (Number.isNaN(seconds)) throw new Error(`Invalid timestamp: ${value}`);
  return { ms: seconds, micros: Number(frac.padEnd(6, '0').slice(0, 6)) };
}

// ---------------------------------------------------------------------------
// Planner
// ---------------------------------------------------------------------------

interface WantedEntry {
  index: number;
  employee_id: string;
  day: string;
  start_time: string;
  end_time: string;
  break_duration: number;
  position: string;
  notes: string | null;
}

const slotKey = (employeeId: string, day: string): string => `${employeeId}:${day}`;
const ms = (iso: string): number => Date.parse(iso);

function isEqual(shift: PlanShift, entry: WantedEntry): boolean {
  return (
    ms(shift.start_time) === ms(entry.start_time) &&
    ms(shift.end_time) === ms(entry.end_time) &&
    shift.position === entry.position &&
    shift.break_duration === entry.break_duration &&
    shift.notes === entry.notes
  );
}

/**
 * True when the edit tuple of `shift` equals the `written` entry, with
 * `IS DISTINCT FROM` semantics: null and '' differ, null and 0 differ. The
 * timestamps compare as instants.
 */
function sameAsWritten(shift: PlanShift, entry: WrittenEntry): boolean {
  return (
    compareTimestamps(shift.start_time, entry.start_time) === 0 &&
    compareTimestamps(shift.end_time, entry.end_time) === 0 &&
    shift.break_duration === (entry.break_duration ?? null) &&
    shift.position === (entry.position ?? null) &&
    shift.notes === (entry.notes ?? null)
  );
}

function overlaps(a: { start_time: string; end_time: string }, b: { start_time: string; end_time: string }): boolean {
  return ms(a.start_time) < ms(b.end_time) && ms(b.start_time) < ms(a.end_time);
}

const byStartThenId = (a: PlanShift, b: PlanShift): number =>
  ms(a.start_time) - ms(b.start_time) || a.id.localeCompare(b.id);

const byId = <T extends { id: string }>(a: T, b: T): number => a.id.localeCompare(b.id);

/** Builds the dry run of a week template apply. Pure: no I/O. */
export function planWeek(input: WeekPlanInput): WeekPlan {
  const mode: PlanMode = input.mode === 'merge' ? 'fill_gaps' : input.mode;
  const { monday, tz } = input;
  const sunday = addDaysToDateStr(monday, DAYS_PER_WEEK - 1);
  const bounds = templateWeekBounds(monday, tz);
  const weekStartMs = ms(bounds.start);
  const weekEndMs = ms(bounds.end);

  const employees = new Map(input.employees.map((e) => [e.id, e]));
  const nameOf = (id: string): string => employees.get(id)?.name ?? '';
  const punched = new Set(input.punchedShiftIds);
  const traded = new Set(input.tradedShiftIds);
  const pinReason = (s: PlanShift): SkipReason | null => {
    if (s.locked) return 'locked';
    if (punched.has(s.id)) return 'has_punch';
    if (traded.has(s.id)) return 'in_trade';
    return null;
  };
  const hasTimeOff = (employeeId: string, day: string): boolean =>
    input.timeOffs.some((t) => t.employee_id === employeeId && t.start_date <= day && day <= t.end_date);

  const live = input.shifts.filter((s) => s.status !== 'cancelled');
  const inWeek = live.filter((s) => ms(s.start_time) >= weekStartMs && ms(s.start_time) <= weekEndMs);
  const shiftDay = new Map(inWeek.map((s) => [s.id, toBusinessDay(s.start_time, tz)]));
  const shiftsBySlot = new Map<string, PlanShift[]>();
  for (const s of inWeek) {
    const key = slotKey(s.employee_id, shiftDay.get(s.id) as string);
    shiftsBySlot.set(key, [...(shiftsBySlot.get(key) ?? []), s]);
  }

  const skip: SkipView[] = [];
  const skipEntry = (entry: WantedEntry, reason: SkipReason, shiftId?: string): void => {
    skip.push({ index: entry.index, employee_id: entry.employee_id, employee_name: nameOf(entry.employee_id), day: entry.day, reason, ...(shiftId ? { shift_id: shiftId } : {}) });
  };
  const wantedBySlot = new Map<string, WantedEntry[]>();
  const templateEmployeeIds = new Set<string>();
  // Replace keeps the shifts of a slot whose entry has no length after a DST gap.
  const heldSlots = new Set<string>();
  let usableEntries = 0;
  input.template.forEach((snap, index) => {
    templateEmployeeIds.add(snap.employee_id);
    const built = buildTemplateEntry(snap, monday, tz);
    if (built.kind === 'bad_day') return;
    if (built.kind === 'invalid_time') throw new WeekPlanLoadError('INVALID_TEMPLATE', 'This template has an invalid shift time.');
    if (built.kind === 'ok') usableEntries += 1;
    const skipAs = (reason: SkipReason, shiftId?: string) =>
      skip.push({ index, employee_id: snap.employee_id, employee_name: nameOf(snap.employee_id) || snap.employee_name, day: built.day, reason, ...(shiftId ? { shift_id: shiftId } : {}) });
    if (!employees.get(snap.employee_id)?.is_active) return skipAs('employee_inactive');
    if (built.kind === 'dst_no_length') {
      heldSlots.add(slotKey(snap.employee_id, built.day));
      return skipAs('dst_no_length');
    }
    if (input.timeOff === 'skip' && hasTimeOff(snap.employee_id, built.day)) return skipAs('time_off');
    const key = slotKey(snap.employee_id, built.day);
    wantedBySlot.set(key, [
      ...(wantedBySlot.get(key) ?? []),
      {
        index,
        employee_id: snap.employee_id,
        day: built.day,
        start_time: built.start_time,
        end_time: built.end_time,
        // A legacy entry can have a null break. The executor inserts 0, so plan with 0.
        break_duration: snap.break_duration ?? 0,
        position: snap.position,
        notes: snap.notes ?? null,
      },
    ]);
  });

  // A template with no entry that gives a shift in this week would delete the week in replace.
  if (input.template.length > 0 && usableEntries === 0) {
    throw new WeekPlanLoadError('INVALID_TEMPLATE', 'This template has no entry that gives a shift in this week.');
  }

  const deletes: PlanShift[] = [];
  const changes: Array<{ shift: PlanShift; entry: WantedEntry }> = [];
  const candidates: WantedEntry[] = [];
  const slots = new Set<string>();
  const keep: string[] = [];

  const slotKeys = new Set([...wantedBySlot.keys(), ...(mode === 'replace' ? shiftsBySlot.keys() : [])]);
  for (const key of [...slotKeys].sort()) {
    const wanted = [...(wantedBySlot.get(key) ?? [])].sort((a, b) => ms(a.start_time) - ms(b.start_time) || a.index - b.index);
    const rest = [...(shiftsBySlot.get(key) ?? [])].sort(byStartThenId);
    const remaining: WantedEntry[] = [];
    for (const entry of wanted) {
      const at = rest.findIndex((s) => isEqual(s, entry));
      if (at >= 0) {
        keep.push(rest[at].id);
        rest.splice(at, 1);
        slots.add(key);
      } else {
        remaining.push(entry);
      }
    }
    if (mode === 'fill_gaps') {
      candidates.push(...remaining);
      continue;
    }
    const pinned = rest.filter((s) => pinReason(s) !== null);
    const unpinned = rest.filter((s) => pinReason(s) === null);
    for (const entry of remaining) {
      const pin = pinned.shift();
      if (pin) {
        skipEntry(entry, pinReason(pin) as SkipReason, pin.id);
        continue;
      }
      const target = unpinned.shift();
      if (target) {
        changes.push({ shift: target, entry });
        slots.add(key);
        continue;
      }
      candidates.push(entry);
    }
    if (!heldSlots.has(key)) deletes.push(...unpinned);
  }

  // An insert must not overlap a live shift of the employee that the apply keeps.
  const touched = new Set([...deletes.map((s) => s.id), ...changes.map((c) => c.shift.id)]);
  const kept = live.filter((s) => !touched.has(s.id));
  const inserts: WantedEntry[] = [];
  for (const entry of candidates) {
    const hit = kept.find((s) => s.employee_id === entry.employee_id && overlaps(s, entry));
    if (hit) {
      skipEntry(entry, 'overlaps_existing_shift', hit.id);
      continue;
    }
    // fill_gaps: an insert that the plan accepts is a live shift for the next candidate.
    if (mode === 'fill_gaps' && inserts.some((i) => i.employee_id === entry.employee_id && overlaps(i, entry))) {
      skipEntry(entry, 'overlaps_existing_shift');
      continue;
    }
    inserts.push(entry);
    slots.add(slotKey(entry.employee_id, entry.day));
  }

  // Views and flags.
  const shiftView = (s: PlanShift): ShiftView => ({
    shift_id: s.id,
    employee_id: s.employee_id,
    employee_name: nameOf(s.employee_id),
    day: shiftDay.get(s.id) ?? toBusinessDay(s.start_time, tz),
    start_time: s.start_time,
    end_time: s.end_time,
  });
  const lost = [...deletes, ...changes.map((c) => c.shift)].sort(byStartThenId);
  const last = input.lastApply;
  // A shift with no entry in the last apply, or with another tuple, has a hand edit.
  // updated_at is not used: a publish or a lock change is not a lost edit.
  // A malformed stored entry (not an object with an id) must not stop the plan.
  const writtenEntries = (last?.written ?? []).filter((w): w is WrittenEntry => w !== null && typeof w === 'object' && typeof w.id === 'string');
  const writtenById = new Map(writtenEntries.map((w) => [w.id, w]));
  const editedAfterApply = last
    ? lost.filter((s) => {
        const entry = writtenById.get(s.id);
        return !entry || !sameAsWritten(s, entry);
      })
    : [];
  // Design 3.1: the shift is on a day where a template employee has approved time off.
  const timeOffCover = lost.filter((s) => {
    const day = shiftDay.get(s.id) as string;
    return [...templateEmployeeIds].some((id) => hasTimeOff(id, day));
  });
  const lastSlots = new Set(last?.slots ?? []);
  const deletedDay = inserts.filter((e) => {
    const key = slotKey(e.employee_id, e.day);
    return lastSlots.has(key) && !shiftsBySlot.has(key);
  });

  const notifyIds = new Set(lost.filter((s) => s.is_published).map((s) => s.employee_id));
  const notify = [...notifyIds]
    .map((id) => ({ employee_id: id, employee_name: nameOf(id) }))
    .sort((a, b) => a.employee_name.localeCompare(b.employee_name) || a.employee_id.localeCompare(b.employee_id));

  const sortedDeletes = [...deletes].sort(byStartThenId);
  const sortedChanges = [...changes].sort((a, b) => byStartThenId(a.shift, b.shift));
  const sortedInserts = [...inserts].sort((a, b) => a.index - b.index);
  const toChange = (entry: WantedEntry) => ({
    start_time: entry.start_time,
    end_time: entry.end_time,
    break_duration: entry.break_duration,
    position: entry.position,
    notes: entry.notes,
  });
  const postForTrade = (entry: WantedEntry): boolean => input.timeOff === 'trade' && hasTimeOff(entry.employee_id, entry.day);

  return {
    mode,
    operations: {
      delete: sortedDeletes.map((s) => s.id),
      change: sortedChanges.map(({ shift, entry }) => ({ id: shift.id, ...toChange(entry) })),
      insert: sortedInserts.map((entry) => ({ employee_id: entry.employee_id, ...toChange(entry), post_for_trade: postForTrade(entry) })),
      slots: [...slots].sort(),
      keep: keep.sort(),
    },
    expected: {
      shifts: [...input.shifts].sort(byId).map((s) => ({ id: s.id, updated_at: s.updated_at })),
      time_off: input.timeOffs
        .filter((t) => t.start_date <= sunday && t.end_date >= monday)
        .sort(byId)
        .map((t) => ({ id: t.id, updated_at: t.updated_at })),
      employees: [...templateEmployeeIds]
        .filter((id) => employees.has(id))
        .sort()
        .map((id) => ({ id, is_active: (employees.get(id) as PlanEmployee).is_active })),
    },
    add: sortedInserts.map((entry) => ({
      index: entry.index,
      employee_id: entry.employee_id,
      employee_name: nameOf(entry.employee_id),
      day: entry.day,
      start_time: entry.start_time,
      end_time: entry.end_time,
      position: entry.position,
      post_for_trade: postForTrade(entry),
    })),
    change: sortedChanges.map(({ shift, entry }) => ({ ...shiftView(shift), index: entry.index, to: toChange(entry) })),
    delete: sortedDeletes.map(shiftView),
    skip: skip.sort((a, b) => a.index - b.index),
    flags: {
      edited_after_apply: editedAfterApply.map(shiftView),
      time_off_cover: timeOffCover.map(shiftView),
      deleted_day: deletedDay.map((e) => ({
        employee_id: e.employee_id,
        employee_name: nameOf(e.employee_id),
        day: e.day,
        start_time: e.start_time,
        end_time: e.end_time,
      })),
    },
    notify,
    holiday_hours: 'not_tracked',
    last_apply: last ? { applied_at: last.applied_at } : null,
  };
}

/** The number of operations the apply writes. Zero with no skip means the week already matches the template. */
export function planChangeCount(plan: WeekPlan): number {
  return plan.operations.insert.length + plan.operations.change.length + plan.operations.delete.length;
}

// ---------------------------------------------------------------------------
// Loader
// ---------------------------------------------------------------------------

/** The client of the shared labor loaders (`LaborQueryClient`). */
type WeekPlanClient = Parameters<typeof fromTable>[0];

/** The input of `planWeek` that the database gives. The caller adds the mode and the time off rule. */
export type WeekPlanLoad = Omit<WeekPlanInput, 'mode' | 'timeOff'>;

export type WeekPlanLoadErrorCode = 'NOT_FOUND' | 'CAPPED' | 'QUERY' | 'INVALID_TEMPLATE';

/**
 * A failure of `loadWeekPlanInput` or `planWeek`. `CAPPED` means that a read
 * is not complete. `INVALID_TEMPLATE` means that a template entry has an
 * invalid stored time.
 */
export class WeekPlanLoadError extends Error {
  readonly code: WeekPlanLoadErrorCode;
  constructor(code: WeekPlanLoadErrorCode, message: string, options?: { cause?: unknown }) {
    // The app compiles with lib ES2020, which has no `ErrorOptions`. Set `cause` here.
    super(message);
    if (options) Object.assign(this, { cause: options.cause });
    this.name = 'WeekPlanLoadError';
    this.code = code;
  }
}

/** The maximum number of shift ids in one `in` filter of a pin query. */
export const WEEK_PLAN_ID_CHUNK = 200;

const DAY_MS = 24 * 60 * 60 * 1000;
const PLAN_SHIFT_COLUMNS =
  'id, employee_id, start_time, end_time, break_duration, position, notes, status, locked, is_published, created_at, updated_at';
const ACTIVE_TRADE_STATUSES = ['open', 'pending_approval'];

async function readAll<T extends { id: string }, K extends keyof T & string>(
  what: string,
  build: () => ReturnType<typeof fromTable>,
  orderKey: K,
): Promise<T[]> {
  const page = await fetchAllKeyset<T, K>(build, orderKey);
  if (page.capped) throw new WeekPlanLoadError('CAPPED', `Too many ${what} for this week. The read is not complete.`);
  return page.rows;
}

/** The ids of `shiftIds` that have a row in `table`, in chunks of `WEEK_PLAN_ID_CHUNK`. */
async function pinnedIds(
  client: WeekPlanClient,
  restaurantId: string,
  shiftIds: string[],
  what: string,
  table: string,
  column: string,
  narrow: (q: ReturnType<typeof fromTable>) => ReturnType<typeof fromTable>,
): Promise<string[]> {
  const found = new Set<string>();
  for (const ids of chunk(shiftIds, WEEK_PLAN_ID_CHUNK)) {
    const rows = await readAll<{ id: string } & Record<string, unknown>, 'id'>(
      what,
      () => narrow(fromTable(client, table).select(`id, ${column}`).eq('restaurant_id', restaurantId).in(column, ids)),
      'id',
    );
    for (const row of rows) found.add(String(row[column]));
  }
  return [...found].sort();
}

/**
 * Reads the input of `planWeek` for one template and one week.
 *
 * - The template entries of `templateId` in `restaurantId`.
 * - The read range: every shift (all statuses) that overlaps the week
 *   +/- 1 day and starts at or after the read start - 24 hours. This is
 *   the read range of `apply_week_template_plan`.
 * - The shift ids with a time punch, and with an active trade.
 * - The approved time off that touches the week.
 * - All employees of the restaurant (every status).
 * - The latest apply record of the week, of any template, with its slots
 *   and its written edit tuples.
 *
 * Every list read uses keyset paging. A read that hits the page cap throws
 * `CAPPED`. A missing template throws `NOT_FOUND`. A failed query throws
 * `QUERY`.
 */
export async function loadWeekPlanInput(
  client: WeekPlanClient,
  restaurantId: string,
  templateId: string,
  monday: string,
  tz: string,
): Promise<WeekPlanLoad> {
  try {
    const templateRes = await fromTable(client, 'schedule_plan_templates')
      .select('id, shifts')
      .eq('restaurant_id', restaurantId)
      .eq('id', templateId)
      .maybeSingle();
    if (templateRes.error) throw templateRes.error;
    const templateRow = templateRes.data as { shifts: unknown } | null;
    if (!templateRow) throw new WeekPlanLoadError('NOT_FOUND', `No week template ${templateId} in this restaurant.`);
    const template = Array.isArray(templateRow.shifts) ? (templateRow.shifts as TemplateSnapshot[]) : [];

    const weekStart = firstInstantOfDay(monday, tz).getTime();
    const weekEnd = firstInstantOfDay(addDaysToDateStr(monday, DAYS_PER_WEEK), tz).getTime();
    const readStart = new Date(weekStart - DAY_MS).toISOString();
    const readEnd = new Date(weekEnd + DAY_MS).toISOString();
    // The lower bound of start_time lets the (restaurant_id, start_time) index bound the scan.
    const readFloor = new Date(weekStart - 2 * DAY_MS).toISOString();
    const sunday = addDaysToDateStr(monday, DAYS_PER_WEEK - 1);

    const [shifts, timeOffs, employees, lastApplyRes] = await Promise.all([
      readAll<PlanShift, 'start_time'>(
        'shifts',
        () =>
          fromTable(client, 'shifts')
            .select(PLAN_SHIFT_COLUMNS)
            .eq('restaurant_id', restaurantId)
            .lte('start_time', readEnd)
            .gte('end_time', readStart)
            .gte('start_time', readFloor),
        'start_time',
      ),
      readAll<PlanTimeOff, 'id'>(
        'time off requests',
        () =>
          fromTable(client, 'time_off_requests')
            .select('id, employee_id, start_date, end_date, updated_at')
            .eq('restaurant_id', restaurantId)
            .eq('status', 'approved')
            .lte('start_date', sunday)
            .gte('end_date', monday),
        'id',
      ),
      readAll<PlanEmployee, 'id'>(
        'employees',
        () => fromTable(client, 'employees').select('id, name, is_active').eq('restaurant_id', restaurantId),
        'id',
      ),
      fromTable(client, 'schedule_template_applications')
        .select('applied_at, slots, written')
        .eq('restaurant_id', restaurantId)
        .eq('week_start', monday)
        .order('applied_at', { ascending: false })
        .range(0, 0),
    ]);
    if (lastApplyRes.error) throw lastApplyRes.error;
    const last = (lastApplyRes.data?.[0] ?? null) as LastApply | null;

    const shiftIds = shifts.map((s) => s.id).sort();
    const [punchedShiftIds, tradedShiftIds] = await Promise.all([
      pinnedIds(client, restaurantId, shiftIds, 'time punches', 'time_punches', 'shift_id', (q) => q),
      pinnedIds(client, restaurantId, shiftIds, 'shift trades', 'shift_trades', 'offered_shift_id', (q) =>
        q.in('status', ACTIVE_TRADE_STATUSES),
      ),
    ]);

    return {
      monday,
      tz,
      template,
      shifts,
      punchedShiftIds,
      tradedShiftIds,
      timeOffs,
      employees,
      lastApply: last
        ? {
            applied_at: last.applied_at,
            slots: Array.isArray(last.slots) ? last.slots : [],
            written: Array.isArray(last.written) ? last.written : [],
          }
        : null,
    };
  } catch (err) {
    if (err instanceof WeekPlanLoadError) throw err;
    const message = err && typeof err === 'object' && 'message' in err ? String(err.message) : String(err);
    throw new WeekPlanLoadError('QUERY', `The week read failed: ${message}`, { cause: err });
  }
}
