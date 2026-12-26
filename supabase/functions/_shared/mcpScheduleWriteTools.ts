/**
 * MCP shift write tools for `update_shift`, `delete_shift`, `create_shift`,
 * and `simulate_schedule_change`. The file has four parts: the arg checks,
 * the preview loaders, the simulate, and the confirm.
 *
 * The preview reads the shift, the employees, the shifts of a window around
 * the change, the conflict RPCs, the open trades, and the labor inputs. It
 * writes nothing. The pure rules are in `mcpScheduleWritePreview.ts`.
 *
 * The confirm (design D1 and D2) checks the token, runs one compare-and-set
 * write, and then notifies a published shift through `notify-shift-changed`.
 */

import { EMPLOYEE_LABOR_SOURCE } from './employeeLaborColumns.ts';
import { projectDailySales } from './labor/dailyLaborPercent.ts';
import { fetchAllKeyset, fetchLaborEmployees, fromTable } from './labor/loaderQuery.ts';
import { addDaysToDateStr, toBusinessDay, weekStartDateStr, businessDayRangeToInstants } from './labor/restaurantClock.ts';
import type { LaborShift } from './labor/types.ts';
import {
  diffConflicts,
  hourLimitConflict,
  laborDelta,
  checkPreviewToken,
  createdShiftId,
  makePreviewToken,
  newPreviewNonce,
  notifyStatusFrom,
  notifyStatusWithoutCall,
  previewRecipients,
  readPreviewToken,
  sameInstant,
  resolveInputTime,
  showTime,
  warningsToConflicts,
  weeklyHours,
  type HourShift,
  type LaborDeltaDay,
  type MarkedConflict,
  type NotifyAnswer,
  type NotifyStatus,
  type PreviewTokenInput,
  type ShiftConflict,
} from './mcpScheduleWritePreview.ts';
import type { ShiftChangeRecipient, ShiftChangeRole } from './shiftChangedNotification.ts';
import { findShiftWarnings } from './shiftWarnings.ts';
import { sendWithdrawnNotices, type TradeNotice } from './mcpTradeNotices.ts';
import { isScheduleWriteTool, type ScheduleWriteToolName } from './mcpScheduleWriteToolDefs.ts';
import { hasPayRatesCapability, hasPosSalesCapability } from './tools-registry.ts';

export {
  SCHEDULE_WRITE_TOOL_DEFINITIONS,
  SCHEDULE_WRITE_TOOL_NAMES,
  isMcpOnlyTool,
  isScheduleWriteTool,
  type ScheduleWriteToolName,
} from './mcpScheduleWriteToolDefs.ts';

// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Client = any; // The Deno client and the Vitest fake have different types.

export type ShiftWriteErrorCode =
  | 'INVALID_ARGUMENTS'
  | 'SHIFT_NOT_FOUND'
  | 'EMPLOYEE_NOT_FOUND'
  | 'SERIES_PARENT'
  | 'DUPLICATE_SHIFT'
  | 'PREVIEW_REQUIRED'
  | 'PREVIEW_MISMATCH'
  | 'STALE_PREVIEW'
  | 'TOOL_PERMISSION_DENIED';

export class ShiftWriteError extends Error {
  /** For `DUPLICATE_SHIFT`: the shift that exists (design D8). */
  shift?: ShiftForWrite;

  constructor(public readonly code: ShiftWriteErrorCode, message: string) {
    super(message);
    this.name = 'ShiftWriteError';
  }
}

export const SHIFT_WRITE_COLUMNS =
  'id, employee_id, start_time, end_time, break_duration, position, notes, status, is_published, locked, ' +
  'recurrence_parent_id, is_recurring, updated_at';

export interface ShiftForWrite {
  id: string;
  employee_id: string;
  start_time: string;
  end_time: string;
  break_duration: number | null;
  position: string | null;
  notes: string | null;
  status: string;
  is_published: boolean;
  locked: boolean;
  recurrence_parent_id: string | null;
  is_recurring: boolean;
  /** The raw string. It goes into the token unchanged (design D1). */
  updated_at: string;
}

function fail(code: ShiftWriteErrorCode, message: string): never {
  throw new ShiftWriteError(code, message);
}

/** Postgres `invalid_text_representation`: an arg such as `shift_id` is not a valid UUID. */
const INVALID_TEXT = '22P02';

function must<T>(res: { data: T | null; error: { message: string; code?: string } | null }, label: string): T {
  if (res.error?.code === INVALID_TEXT) fail('INVALID_ARGUMENTS', `An id in the args is not valid: ${res.error.message}`);
  if (res.error) throw new Error(`Failed to fetch ${label}: ${res.error.message}`);
  return res.data as T;
}

/** Gives `notify`. A value that is not a boolean gives `INVALID_ARGUMENTS`. */
function requireNotify(args: Record<string, unknown>): boolean {
  if (typeof args.notify !== 'boolean') fail('INVALID_ARGUMENTS', 'notify must be true or false.');
  return args.notify;
}

/** Gives `shift_id` and `notify` of an update or a delete. */
function requireTarget(args: Record<string, unknown>): { shiftId: string; notify: boolean } {
  if (typeof args.shift_id !== 'string' || args.shift_id === '') fail('INVALID_ARGUMENTS', 'shift_id is required.');
  return { shiftId: args.shift_id, notify: requireNotify(args) };
}

/** One select by `restaurant_id` and `id`. A shift of another restaurant gives `SHIFT_NOT_FOUND`. */
export async function loadShiftForWrite(
  supabase: Client,
  restaurantId: string,
  shiftId: string,
): Promise<ShiftForWrite> {
  const res = await supabase
    .from('shifts')
    .select(SHIFT_WRITE_COLUMNS)
    .eq('restaurant_id', restaurantId)
    .eq('id', shiftId)
    .maybeSingle();
  const row = must<ShiftForWrite | null>(res, 'shift');
  if (!row) return fail('SHIFT_NOT_FOUND', `No shift ${shiftId} in this restaurant.`);
  return row;
}

/** The fields of `update_shift` that change the shift. */
const CHANGE_FIELDS = ['employee_id', 'start', 'end', 'break', 'position', 'notes'] as const;

/** The change args of a call, as given. The flags, `shift_id`, and `notify` are not in it. */
export function changeArgsOf(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of CHANGE_FIELDS) if (args[key] !== undefined) out[key] = args[key];
  return out;
}

/**
 * The token input for a call. The preview and the confirm use this one function.
 * The hash includes the restaurant time zone, because a wall-clock time in the
 * args resolves in that zone (D1). A zone change after the preview gives
 * PREVIEW_MISMATCH, not a different instant.
 */
export function previewTokenInputFor(
  ctx: Readonly<Pick<PreviewContext, 'restaurantId' | 'tz'>>,
  tool: ScheduleWriteToolName,
  args: Record<string, unknown>,
  updatedAt: string | null,
  nonce: string | null = null,
): PreviewTokenInput {
  const { restaurantId, tz } = ctx;
  if (tool === 'create_shift') {
    // D8: the token of a create hashes the args and the nonce of the preview.
    return { restaurantId, tz, tool, shiftId: null, updatedAt: null, args: changeArgsOf(args), notify: args.notify === true, nonce };
  }
  return {
    restaurantId,
    tz,
    tool,
    shiftId: String(args.shift_id),
    updatedAt,
    args: tool === 'delete_shift' ? {} : changeArgsOf(args),
    notify: args.notify === true,
  };
}

export interface PreviewContext {
  restaurantId: string;
  tz: string;
  now: Date;
}

export interface ShiftSide {
  employee_id: string;
  start_time: string;
  end_time: string;
  break_duration: number | null;
  position: string | null;
  notes: string | null;
}

/** Checks the args and gives the shift after the change. */
export function resolveAfter(shift: ShiftSide, args: Record<string, unknown>, tz: string): ShiftSide {
  const change = changeArgsOf(args);
  if (Object.keys(change).length === 0) fail('INVALID_ARGUMENTS', 'Give at least one field to change.');
  const time = (key: 'start' | 'end', current: string): string => {
    if (change[key] === undefined) return current;
    const iso = resolveInputTime(change[key], tz);
    return iso ?? fail('INVALID_ARGUMENTS', `${key} is not a valid time.`);
  };
  const text = (key: 'position' | 'notes', current: string | null): string | null => {
    const v = change[key];
    if (v === undefined) return current;
    if (v !== null && typeof v !== 'string') fail('INVALID_ARGUMENTS', `${key} must be a string.`);
    // shifts.position is NOT NULL, so a null or blank position fails before the write.
    if (key === 'position' && (v === null || v.trim() === '')) fail('INVALID_ARGUMENTS', 'position must not be empty.');
    return v;
  };
  const brk = change.break;
  if (brk !== undefined && !(typeof brk === 'number' && Number.isInteger(brk) && brk >= 0)) {
    fail('INVALID_ARGUMENTS', 'break must be a whole number of minutes, 0 or more.');
  }
  const employee = change.employee_id;
  if (employee !== undefined && (typeof employee !== 'string' || employee === '')) {
    fail('INVALID_ARGUMENTS', 'employee_id must be a string.');
  }
  const after: ShiftSide = {
    employee_id: typeof employee === 'string' ? employee : shift.employee_id,
    start_time: time('start', shift.start_time),
    end_time: time('end', shift.end_time),
    break_duration: typeof brk === 'number' ? brk : shift.break_duration,
    position: text('position', shift.position),
    notes: text('notes', shift.notes),
  };
  if (Date.parse(after.end_time) <= Date.parse(after.start_time)) {
    fail('INVALID_ARGUMENTS', 'end must be after start.');
  }
  return after;
}

/** Checks the args of `create_shift` and gives the new shift. */
function resolveCreate(args: Record<string, unknown>, tz: string): ShiftSide {
  for (const key of ['employee_id', 'start', 'end', 'position'] as const) {
    if (args[key] === undefined || args[key] === null || args[key] === '') fail('INVALID_ARGUMENTS', `${key} is required.`);
  }
  const blank: ShiftSide = { employee_id: '', start_time: '', end_time: '', break_duration: 0, position: null, notes: null };
  return resolveAfter(blank, args, tz);
}

export interface EmployeeInfo {
  id: string;
  name: string;
  date_of_birth: string | null;
  is_minor: boolean | null;
  is_active: boolean;
}

export async function loadEmployees(supabase: Client, restaurantId: string, ids: string[]): Promise<Map<string, EmployeeInfo>> {
  const res = await supabase
    .from(EMPLOYEE_LABOR_SOURCE)
    .select('id, name, date_of_birth, is_minor, is_active')
    .eq('restaurant_id', restaurantId)
    .in('id', ids);
  const rows = must<EmployeeInfo[] | null>(res, 'employees') ?? [];
  return new Map(rows.map((r) => [r.id, r]));
}

/** An employee that is not active in the restaurant gives `EMPLOYEE_NOT_FOUND`. */
function requireActive(employees: Map<string, EmployeeInfo>, employeeId: string): void {
  if (employees.get(employeeId)?.is_active !== true) {
    fail('EMPLOYEE_NOT_FOUND', `No active employee ${employeeId} in this restaurant.`);
  }
}

const isSide = (s: ShiftSide | null): s is ShiftSide => s !== null;

/** The distinct (employee, restaurant week) pairs of the sides. */
export function weeksOf(sides: ShiftSide[], tz: string): { employeeId: string; weekStart: string }[] {
  const byKey = new Map<string, { employeeId: string; weekStart: string }>();
  for (const s of sides) {
    const weekStart = weekStartDateStr(toBusinessDay(s.start_time, tz));
    byKey.set(`${s.employee_id}|${weekStart}`, { employeeId: s.employee_id, weekStart });
  }
  return [...byKey.values()];
}

const DAY_MS = 86_400_000;

/** Merges the `[start, end]` ranges that overlap or touch. The output is sorted by start. */
function mergeRanges(ranges: [number, number][]): [number, number][] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [from, to] of sorted) {
    const last = out[out.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/** The shifts that start in each range, with keyset paging, so no read stops at the row cap. */
async function loadShiftsInRanges<T extends { id: string; start_time: string }>(
  supabase: Client,
  restaurantId: string,
  columns: string,
  ranges: [number, number][],
  employeeIds: string[] | null,
): Promise<T[]> {
  const pages = await Promise.all(
    mergeRanges(ranges).map(([from, to]) =>
      fetchAllKeyset<T, 'start_time'>(() => {
        const q = fromTable(supabase, 'shifts').select(columns).eq('restaurant_id', restaurantId);
        return (employeeIds ? q.in('employee_id', employeeIds) : q)
          .neq('status', 'cancelled')
          .gte('start_time', new Date(from).toISOString())
          .lte('start_time', new Date(to).toISOString());
      }, 'start_time'),
    ),
  );
  // A capped read is not complete. Conflicts and labor from it would be wrong, so stop.
  if (pages.some((p) => p.capped)) throw new Error('Too many shifts in the preview window. The read is not complete.');
  // The merged ranges do not overlap, so no row is in two pages.
  return pages.flatMap((p) => p.rows);
}

/**
 * The shifts of the employees from 8 days before to 8 days after each change
 * time: the week plus neighbors. Changes far apart give separate reads.
 */
export function loadWindowShifts(
  supabase: Client,
  restaurantId: string,
  employeeIds: string[],
  times: string[],
): Promise<(HourShift & { id: string })[]> {
  const ranges = times.map((t): [number, number] => [Date.parse(t) - 8 * DAY_MS, Date.parse(t) + 8 * DAY_MS]);
  return loadShiftsInRanges<HourShift & { id: string }>(
    supabase,
    restaurantId,
    'id, employee_id, start_time, end_time, break_duration, status',
    ranges,
    employeeIds,
  );
}

export interface Slot {
  employee_id: string;
  start_time: string;
  end_time: string;
}

/** The most conflict RPCs that run at one time (D6). */
const RPC_LIMIT = 6;

/** Runs the tasks with at most `limit` of them at one time. The answers keep the task order. */
async function runPool<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const out: T[] = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const i = next++;
      out[i] = await tasks[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return out;
}

/**
 * The time-off and availability conflicts of each slot. Duplicate slots run once,
 * and at most `RPC_LIMIT` RPCs run at one time (D6). The web tools use it too.
 */
export async function rpcConflicts(supabase: Client, restaurantId: string, slots: Slot[]) {
  const keyOf = (s: Slot) => JSON.stringify([s.employee_id, s.start_time, s.end_time]);
  const unique = [...new Map(slots.map((s) => [keyOf(s), s])).values()];
  const tasks = unique.flatMap((s) => [
    () =>
      supabase.rpc('check_timeoff_conflict', {
        p_employee_id: s.employee_id,
        p_start_time: s.start_time,
        p_end_time: s.end_time,
      }),
    () =>
      supabase.rpc('check_availability_conflict', {
        p_employee_id: s.employee_id,
        p_restaurant_id: restaurantId,
        p_start_time: s.start_time,
        p_end_time: s.end_time,
      }),
  ]);
  type RpcAnswer = { data: Record<string, unknown>[] | null; error: { message: string } | null };
  const results = await runPool<RpcAnswer>(tasks, RPC_LIMIT);
  const answers = new Map<string, Omit<ShiftConflict, 'shift_id'>[]>();
  unique.forEach((s, i) => {
    const out: Omit<ShiftConflict, 'shift_id'>[] = [];
    for (const r of (must(results[2 * i], 'time off conflicts') ?? [])) {
      out.push({
        type: 'time_off',
        employee_id: s.employee_id,
        other_id: (r.time_off_id as string | undefined) ?? null,
        detail: `${r.status} time off from ${r.start_date} to ${r.end_date}`,
      });
    }
    for (const r of (must(results[2 * i + 1], 'availability conflicts') ?? [])) {
      out.push({
        type: 'availability',
        employee_id: s.employee_id,
        other_id: null,
        detail: String(r.message ?? 'outside availability'),
      });
    }
    answers.set(keyOf(s), out);
  });
  return (s: Slot, shiftId: string): ShiftConflict[] =>
    (answers.get(keyOf(s)) ?? []).map((c) => ({ ...c, shift_id: shiftId }));
}

/** Overlap, short rest, and weekly hours of the target shift in one shift set. */
export function shiftSetConflicts(
  set: (HourShift & { id: string })[],
  shiftId: string,
  employees: Map<string, EmployeeInfo>,
  weeks: { employeeId: string; weekStart: string }[],
  tz: string,
): ShiftConflict[] {
  const warnings = findShiftWarnings(set).filter((w) => w.shift_id === shiftId || w.other_shift_id === shiftId);
  const out = warningsToConflicts(warnings, set);
  for (const { employeeId, weekStart } of weeks) {
    const emp = employees.get(employeeId);
    const c = hourLimitConflict({
      employeeId,
      hours: weeklyHours(set, employeeId, weekStart, tz),
      dob: emp?.date_of_birth ?? null,
      weekStart,
      viewSaysMinor: emp?.is_minor === true,
    });
    if (c) out.push(c);
  }
  return out;
}

/** The open or pending trades of the shifts, in one read. */
export async function loadOpenTrades(supabase: Client, restaurantId: string, shiftIds: string[]) {
  if (shiftIds.length === 0) return [];
  const res = await supabase
    .from('shift_trades')
    .select('id, status, offered_shift_id')
    .eq('restaurant_id', restaurantId)
    .in('offered_shift_id', shiftIds)
    .in('status', ['open', 'pending_approval']);
  return must<{ id: string; status: string; offered_shift_id: string }[] | null>(res, 'shift trades') ?? [];
}

async function hasSeriesChildren(supabase: Client, restaurantId: string, shiftId: string): Promise<boolean> {
  const res = await supabase
    .from('shifts')
    .select('id')
    .eq('restaurant_id', restaurantId)
    .eq('recurrence_parent_id', shiftId)
    .limit(1);
  return (must<unknown[] | null>(res, 'series children') ?? []).length > 0;
}

export interface Hidden {
  hidden: true;
  reason: string;
}

/** One changed shift for the labor: its state before and after all the changes. */
export interface LaborChange {
  id: string;
  before: ShiftSide | null;
  after: ShiftSide | null;
  /** True when the shift is cancelled. A cancelled shift has no labor cost before or after. */
  cancelled: boolean;
}

/** The labor change of each touched day (D7), behind `view:pay_rates` and `view:pos_sales`. */
export async function loadLabor(supabase: Client, ctx: PreviewContext, changed: LaborChange[]): Promise<LaborDeltaDay[] | Hidden> {
  const { restaurantId, tz, now } = ctx;
  const [payRates, posSales] = await Promise.all([
    hasPayRatesCapability(restaurantId, supabase),
    hasPosSalesCapability(restaurantId, supabase),
  ]);
  if (!payRates) return { hidden: true, reason: 'needs view:pay_rates' };
  if (!posSales) return { hidden: true, reason: 'needs view:pos_sales' };
  const settingsRes = await supabase
    .from('staffing_settings')
    .select('lookback_weeks, target_labor_pct')
    .eq('restaurant_id', restaurantId)
    .maybeSingle();
  const settings = must<{ lookback_weeks: number; target_labor_pct: number } | null>(settingsRes, 'staffing settings');
  if (!settings) return { hidden: true, reason: 'no staffing settings' };

  const sides = changed.flatMap((c) => [c.before, c.after]).filter(isSide);
  const days = [...new Set(sides.map((s) => toBusinessDay(s.start_time, tz)))].sort();
  // One range for each touched day, so the read does not grow with the span between the days.
  const dayRanges = days.map((d): [number, number] => {
    const { start, end } = businessDayRangeToInstants(d, d, tz);
    return [start.getTime(), end.getTime()];
  });
  const today = toBusinessDay(now, tz);
  const [dayShifts, employees, sales] = await Promise.all([
    loadShiftsInRanges<LaborShift & { id: string; start_time: string }>(
      supabase,
      restaurantId,
      'id, employee_id, start_time, end_time, break_duration',
      dayRanges,
      null,
    ),
    fetchLaborEmployees(supabase, restaurantId),
    supabase.rpc('get_hourly_sales_pattern', {
      p_restaurant_id: restaurantId,
      p_start_date: addDaysToDateStr(today, -settings.lookback_weeks * 7),
      p_end_date: today,
      p_interval_minutes: 60,
      p_view: 'by_date',
    }),
  ]);
  const salesData = must<{ days?: { date: string; day_total: unknown }[] } | null>(sales, 'sales pattern');
  const rows = (salesData?.days ?? []).map((d) => ({ sale_date: d.date, total_price: Number(d.day_total) || 0 }));
  const changedIds = new Set(changed.map((c) => c.id));
  const others = dayShifts.filter((s) => !changedIds.has(s.id));
  const live = changed.filter((c) => !c.cancelled);
  const asLabor = (s: ShiftSide): LaborShift => ({
    employee_id: s.employee_id,
    start_time: s.start_time,
    end_time: s.end_time,
    break_duration: s.break_duration ?? 0,
  });
  return laborDelta({
    shiftsBefore: [...others, ...live.flatMap((c) => (c.before ? [asLabor(c.before)] : []))],
    shiftsAfter: [...others, ...live.flatMap((c) => (c.after ? [asLabor(c.after)] : []))],
    employees: employees.rows,
    days,
    tz,
    projectedSalesByDay: projectDailySales(rows, days, { excludeDate: today }),
    targetPct: settings.target_labor_pct,
  });
}

/** An employee that a write notifies. */
export interface NotifiedEmployee {
  id: string;
  name: string | null;
  role: ShiftChangeRole;
}

/** The recipients with the employee names. */
function namedRecipients(recipients: ShiftChangeRecipient[], employees: Map<string, EmployeeInfo>): NotifiedEmployee[] {
  return recipients.map((r) => ({ id: r.employeeId, name: employees.get(r.employeeId)?.name ?? null, role: r.role }));
}

export interface PreviewSide {
  employee: { id: string; name: string | null };
  start: { utc: string; local: string };
  end: { utc: string; local: string };
  break: number | null;
  position: string | null;
  notes: string | null;
}

export interface ShiftWritePreview {
  action: ScheduleWriteToolName;
  preview: true;
  preview_token: string;
  shift_id: string;
  published: boolean;
  tz: string;
  /** Null for a create. */
  before: PreviewSide | null;
  after: PreviewSide | null;
  notifications: { will_notify: NotifiedEmployee[]; note: string | null };
  conflicts: MarkedConflict[];
  labor: LaborDeltaDay[] | Hidden;
}

export function previewSide(s: ShiftSide, tz: string, employees: Map<string, EmployeeInfo>): PreviewSide {
  return {
    employee: { id: s.employee_id, name: employees.get(s.employee_id)?.name ?? null },
    start: showTime(s.start_time, tz),
    end: showTime(s.end_time, tz),
    break: s.break_duration,
    position: s.position,
    notes: s.notes,
  };
}

const DRAFT_NOTE = 'This shift is a draft. Nobody gets a notification.';
const NOTIFY_OFF_NOTE = 'notify is false. Nobody gets a notification.';

/** Checks the args of `create_shift` and the employee. The preview and the confirm use it. */
async function checkCreate(supabase: Client, ctx: PreviewContext, args: Record<string, unknown>) {
  requireNotify(args);
  const after = resolveCreate(args, ctx.tz);
  const employees = await loadEmployees(supabase, ctx.restaurantId, [after.employee_id]);
  requireActive(employees, after.employee_id);
  return { after, employees };
}

/** The preview of `create_shift`. The shift id is the id that the confirm inserts (D8). */
async function buildCreatePreview(
  supabase: Client,
  ctx: PreviewContext,
  args: Record<string, unknown>,
): Promise<ShiftWritePreview> {
  const { restaurantId, tz } = ctx;
  const { after, employees } = await checkCreate(supabase, ctx, args);
  const previewToken = await makePreviewToken(
    previewTokenInputFor(ctx, 'create_shift', args, null, newPreviewNonce()),
  );
  const shiftId = createdShiftId(previewToken);
  const [window, rpcFor, labor] = await Promise.all([
    loadWindowShifts(supabase, restaurantId, [after.employee_id], [after.start_time, after.end_time]),
    rpcConflicts(supabase, restaurantId, [after]),
    loadLabor(supabase, ctx, [{ id: shiftId, before: null, after, cancelled: false }]),
  ]);
  const weekStart = weekStartDateStr(toBusinessDay(after.start_time, tz));
  const weeks = [{ employeeId: after.employee_id, weekStart }];
  const set = [...window, { id: shiftId, status: 'scheduled', ...after }];
  // The week before the create: a weekly warning that exists already is not new.
  const conflictsBefore = shiftSetConflicts(window, shiftId, employees, weeks, tz);
  const conflicts = [...shiftSetConflicts(set, shiftId, employees, weeks, tz), ...rpcFor(after, shiftId)];
  return {
    action: 'create_shift',
    preview: true,
    preview_token: previewToken,
    shift_id: shiftId,
    published: false,
    tz,
    before: null,
    after: previewSide(after, tz, employees),
    notifications: { will_notify: [], note: DRAFT_NOTE },
    conflicts: diffConflicts(conflictsBefore, conflicts),
    labor,
  };
}

/** The text of an `open_trade` conflict. A change of employee cancels the trade (trade gaps D4, D9). */
export function tradeDetail(t: { id: string; status: string }, change: 'delete' | 'move' | 'keep'): string {
  if (change === 'delete') return `the delete also deletes the ${t.status} trade ${t.id}`;
  if (change === 'move') return `the ${t.status} trade ${t.id} is cancelled: the shift moves to another employee`;
  return `the ${t.status} trade ${t.id} stays with the current holder`;
}

/** The `open_trade` conflict of a trade. It is after-only, so it shows `new: true` (D6). */
function tradeConflict(
  t: { id: string; status: string },
  holderId: string,
  shiftId: string,
  change: 'delete' | 'move' | 'keep',
): ShiftConflict {
  return { type: 'open_trade', employee_id: holderId, other_id: t.id, shift_id: shiftId, detail: tradeDetail(t, change) };
}

interface StepConflictsInput {
  setBefore: (HourShift & { id: string })[];
  setAfter: (HourShift & { id: string })[];
  before: ShiftSide | null;
  after: ShiftSide | null;
  shiftId: string;
  trades: { id: string; status: string }[];
  isDelete: boolean;
  employees: Map<string, EmployeeInfo>;
  rpcFor: (s: Slot, shiftId: string) => ShiftConflict[];
  tz: string;
}

/** The conflicts of one shift change, marked new or not. The preview and the simulate use it. */
function stepConflicts(input: StepConflictsInput): MarkedConflict[] {
  const { setBefore, setAfter, before, after, shiftId, trades, isDelete, employees, rpcFor, tz } = input;
  const weeks = weeksOf([before, after].filter(isSide), tz);
  const tradeChange = isDelete ? 'delete' : after && before && after.employee_id !== before.employee_id ? 'move' : 'keep';
  // A create has no before side, but its week has hours before it. Compare against them.
  const conflictsBefore = [
    ...shiftSetConflicts(setBefore, shiftId, employees, weeks, tz),
    ...(before ? rpcFor(before, shiftId) : []),
  ];
  const conflictsAfter = [
    ...shiftSetConflicts(setAfter, shiftId, employees, weeks, tz),
    ...(after ? rpcFor(after, shiftId) : []),
    ...(before ? trades.map((t) => tradeConflict(t, before.employee_id, shiftId, tradeChange)) : []),
  ];
  return diffConflicts(conflictsBefore, conflictsAfter);
}

/** The preview result of design section 4. */
export async function buildPreview(
  supabase: Client,
  ctx: PreviewContext,
  tool: ScheduleWriteToolName,
  args: Record<string, unknown>,
): Promise<ShiftWritePreview> {
  if (tool === 'create_shift') return buildCreatePreview(supabase, ctx, args);
  const { restaurantId, tz } = ctx;
  const { shiftId, notify } = requireTarget(args);

  const shift = await loadShiftForWrite(supabase, restaurantId, shiftId);
  const before: ShiftSide = shift;
  const after = tool === 'update_shift' ? resolveAfter(shift, args, tz) : null;
  if (tool === 'delete_shift' && (await hasSeriesChildren(supabase, restaurantId, shiftId))) {
    fail('SERIES_PARENT', 'This shift is the parent of a series. Use the Scheduling page to delete a series.');
  }

  const employeeIds = [...new Set([before.employee_id, ...(after ? [after.employee_id] : [])])];
  const employees = await loadEmployees(supabase, restaurantId, employeeIds);
  if (after && args.employee_id !== undefined) requireActive(employees, after.employee_id);

  const sides = [before, after].filter(isSide);
  const [window, trades, rpcFor, labor] = await Promise.all([
    loadWindowShifts(supabase, restaurantId, employeeIds, sides.flatMap((s) => [s.start_time, s.end_time])),
    loadOpenTrades(supabase, restaurantId, [shiftId]),
    rpcConflicts(supabase, restaurantId, sides),
    loadLabor(supabase, ctx, [{ id: shiftId, before, after, cancelled: shift.status === 'cancelled' }]),
  ]);

  const row = (s: ShiftSide) => ({ id: shiftId, status: shift.status, ...s });
  const others = window.filter((s) => s.id !== shiftId);
  const setBefore = [...others, row(before)];
  const setAfter = after ? [...others, row(after)] : others;
  const conflicts = stepConflicts({
    setBefore,
    setAfter,
    before,
    after,
    shiftId,
    trades,
    isDelete: tool === 'delete_shift',
    employees,
    rpcFor,
    tz,
  });

  const side = (s: ShiftSide) => previewSide(s, tz, employees);
  const recipients = previewRecipients({
    published: shift.is_published,
    notify,
    op: tool === 'delete_shift' ? 'delete' : 'update',
    beforeEmployeeId: before.employee_id,
    afterEmployeeId: after?.employee_id ?? null,
  });
  let note: string | null = null;
  if (!shift.is_published) note = DRAFT_NOTE;
  else if (!notify) note = NOTIFY_OFF_NOTE;

  const token = previewTokenInputFor({ restaurantId, tz }, tool, args, shift.updated_at);
  return {
    action: tool,
    preview: true,
    preview_token: await makePreviewToken(token),
    shift_id: shiftId,
    published: shift.is_published,
    tz,
    before: side(before),
    after: after ? side(after) : null,
    notifications: {
      will_notify: namedRecipients(recipients, employees),
      note,
    },
    conflicts,
    labor,
  };
}

// ---------------------------------------------------------------------------
// Simulate (design D6, D9)
// ---------------------------------------------------------------------------

/** The most changes that one `simulate_schedule_change` call takes (D9). */
export const MAX_SIMULATED_CHANGES = 20;

type SimAction = 'create' | 'update' | 'delete';

const TOOL_OF: Record<SimAction, ScheduleWriteToolName> = {
  create: 'create_shift',
  update: 'update_shift',
  delete: 'delete_shift',
};

/** An own key of `TOOL_OF`. An inherited name such as `constructor` is not an action. */
const isSimAction = (value: unknown): value is SimAction =>
  typeof value === 'string' && Object.hasOwn(TOOL_OF, value);

export interface SimulatedChange {
  index: number;
  action: ScheduleWriteToolName;
  /** A `simulated-<n>` id for a create. */
  shift_id: string;
  published: boolean;
  before: PreviewSide | null;
  after: PreviewSide | null;
  conflicts: MarkedConflict[];
}

export interface SimulationResult {
  simulated: true;
  tz: string;
  changes: SimulatedChange[];
  labor: LaborDeltaDay[] | Hidden;
}

interface SimStep {
  action: ScheduleWriteToolName;
  id: string;
  published: boolean;
  status: string;
  before: ShiftSide | null;
  after: ShiftSide | null;
  /** True when the step sets the employee, so the employee must be active. */
  setsEmployee: boolean;
}

export const sideOf = (r: ShiftForWrite): ShiftSide => ({
  employee_id: r.employee_id,
  start_time: r.start_time,
  end_time: r.end_time,
  break_duration: r.break_duration,
  position: r.position,
  notes: r.notes,
});

/** Checks the change list and applies it in memory, in order. */
function applyChanges(list: Record<string, unknown>[], originals: Map<string, ShiftForWrite>, tz: string): SimStep[] {
  const current = new Map<string, ShiftSide | null>([...originals].map(([id, r]) => [id, sideOf(r)]));
  return list.map((c, i): SimStep => {
    const action = TOOL_OF[c.action as SimAction];
    if (action === 'create_shift') {
      return {
        action,
        id: `simulated-${i + 1}`,
        published: false,
        status: 'scheduled',
        before: null,
        after: resolveCreate(c, tz),
        setsEmployee: true,
      };
    }
    const id = c.shift_id as string;
    const before = current.get(id) ?? fail('INVALID_ARGUMENTS', `change ${i + 1}: an earlier change deletes shift ${id}.`);
    const after = action === 'update_shift' ? resolveAfter(before, c, tz) : null;
    current.set(id, after);
    const row = originals.get(id)!;
    return { action, id, published: row.is_published, status: row.status, before, after, setsEmployee: c.employee_id !== undefined };
  });
}

/** Reads the target shifts in one read. A missing or cross-restaurant id gives `SHIFT_NOT_FOUND`. */
export async function loadTargets(supabase: Client, restaurantId: string, ids: string[]): Promise<Map<string, ShiftForWrite>> {
  if (ids.length === 0) return new Map();
  const res = await supabase.from('shifts').select(SHIFT_WRITE_COLUMNS).eq('restaurant_id', restaurantId).in('id', ids);
  const rows = must<ShiftForWrite[] | null>(res, 'target shifts') ?? [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of ids) if (!byId.has(id)) fail('SHIFT_NOT_FOUND', `No shift ${id} in this restaurant.`);
  return byId;
}

/**
 * `simulate_schedule_change`: the preview of at most 20 changes, applied in
 * memory in order. It writes nothing. It makes one target read, one window
 * read, at most `RPC_LIMIT` RPCs at one time, and one sales call (D6).
 */
export async function simulateScheduleChange(
  supabase: Client,
  ctx: PreviewContext,
  args: Record<string, unknown>,
): Promise<SimulationResult> {
  const { restaurantId, tz } = ctx;
  const list = args.changes;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_SIMULATED_CHANGES) {
    fail('INVALID_ARGUMENTS', `changes must hold 1 to ${MAX_SIMULATED_CHANGES} changes.`);
  }
  const changes = list as Record<string, unknown>[];
  changes.forEach((c, i) => {
    if (typeof c !== 'object' || c === null || !isSimAction(c.action)) {
      fail('INVALID_ARGUMENTS', `change ${i + 1}: action must be create, update, or delete.`);
    }
    if (c.action !== 'create' && (typeof c.shift_id !== 'string' || c.shift_id === '')) {
      fail('INVALID_ARGUMENTS', `change ${i + 1}: shift_id is required.`);
    }
  });

  const ids = [...new Set(changes.filter((c) => c.action !== 'create').map((c) => c.shift_id as string))];
  const originals = await loadTargets(supabase, restaurantId, ids);
  const steps = applyChanges(changes, originals, tz);

  const slots = steps.flatMap((s) => [s.before, s.after]).filter(isSide);
  const allSides = [...[...originals.values()].map(sideOf), ...slots];
  const employeeIds = [...new Set(allSides.map((s) => s.employee_id))];
  const employees = await loadEmployees(supabase, restaurantId, employeeIds);
  for (const step of steps) {
    if (step.setsEmployee && step.after) requireActive(employees, step.after.employee_id);
  }

  const finalOf = new Map<string, ShiftSide | null>(steps.map((s) => [s.id, s.after]));
  const laborChanges: LaborChange[] = [...finalOf].map(([id, after]) => {
    const row = originals.get(id);
    return { id, before: row ? sideOf(row) : null, after, cancelled: row?.status === 'cancelled' };
  });
  const [window, trades, rpcFor, labor] = await Promise.all([
    loadWindowShifts(supabase, restaurantId, employeeIds, allSides.flatMap((s) => [s.start_time, s.end_time])),
    loadOpenTrades(supabase, restaurantId, ids),
    rpcConflicts(supabase, restaurantId, slots),
    loadLabor(supabase, ctx, laborChanges),
  ]);

  // The shift set before each step. A step changes one shift of the set.
  type SetRow = HourShift & { id: string };
  const set = new Map<string, SetRow>(window.map((r) => [r.id, r]));
  for (const [id, r] of originals) set.set(id, { id, status: r.status, ...sideOf(r) });
  const out = steps.map((step, i): SimulatedChange => {
    const setBefore = [...set.values()];
    if (step.after) set.set(step.id, { id: step.id, status: step.status, ...step.after });
    else set.delete(step.id);
    const setAfter = [...set.values()];
    const conflicts = stepConflicts({
      setBefore,
      setAfter,
      before: step.before,
      after: step.after,
      shiftId: step.id,
      trades: trades.filter((t) => t.offered_shift_id === step.id),
      isDelete: step.action === 'delete_shift',
      employees,
      rpcFor,
      tz,
    });
    return {
      index: i + 1,
      action: step.action,
      shift_id: step.id,
      published: step.published,
      before: step.before ? previewSide(step.before, tz, employees) : null,
      after: step.after ? previewSide(step.after, tz, employees) : null,
      conflicts,
    };
  });
  return { simulated: true, tz, changes: out, labor };
}

// ---------------------------------------------------------------------------
// Confirm (design D1, D2, D9)
// ---------------------------------------------------------------------------

export interface ShiftWriteResult {
  action: ScheduleWriteToolName;
  changed: true;
  shift_id: string;
  /**
   * `notified` lists the employees that the change concerns. On `partial`,
   * `note` says that the list does not show which of them got the message:
   * the notifier reports counts only. On `no_channel`, `note` says that
   * nobody was reached and the manager must tell them directly.
   */
  notification: { status: NotifyStatus; notified: NotifiedEmployee[]; note?: string };
  /**
   * Trade gaps D4: the `withdrawn` notices of the trades that the change of
   * employee cancelled. Absent when the write found no trade to cancel.
   */
  trade_notices?: TradeNotice[];
}

const NO_CHANNEL_NOTE =
  'Nobody was notified: these employees have no email address and no app device. Tell them directly.';

const PARTIAL_NOTE =
  'Some of these employees were not reached. The notifier reports counts only, so this list does not show who got the message. Call get_pending_notifications to see who still has no sent notification.';

/** The columns of the update for each change field. */
const COLUMN_OF: Record<(typeof CHANGE_FIELDS)[number], keyof ShiftSide> = {
  employee_id: 'employee_id',
  start: 'start_time',
  end: 'end_time',
  break: 'break_duration',
  position: 'position',
  notes: 'notes',
};

/** Design D9 and fact 18: a scope `this` edit of a recurring shift detaches it. */
const DETACH = { recurrence_parent_id: null, is_recurring: false, recurrence_pattern: null };

/** D1 step 1. Gives the raw `updated_at` of the token. It is null for a create. */
async function tokenUpdatedAt(
  ctx: Readonly<Pick<PreviewContext, 'restaurantId' | 'tz'>>,
  tool: ScheduleWriteToolName,
  args: Record<string, unknown>,
): Promise<string | null> {
  const token = args.preview_token;
  if (typeof token !== 'string' || token === '') {
    return fail('PREVIEW_REQUIRED', 'Call the tool with preview: true first, then confirm with its preview_token.');
  }
  const parts = readPreviewToken(token);
  const u = parts?.updatedAt;
  // A create token has a nonce and no updated_at. An update or a delete token has the reverse.
  const shapeOk = tool === 'create_shift'
    ? u === null && parts?.nonce !== null
    : typeof u === 'string' && parts?.nonce === null;
  const input = previewTokenInputFor(ctx, tool, args, u ?? null, parts?.nonce ?? null);
  const ok = shapeOk && (await checkPreviewToken(token, input)) === 'ok';
  if (!ok) return fail('PREVIEW_MISMATCH', 'The args or the restaurant time zone are not the same as in the preview. Run the preview again.');
  return u ?? null;
}

/** D1 step 3: the write changed zero rows. Find out why. */
async function triageZeroRows(supabase: Client, restaurantId: string, shiftId: string, u: string): Promise<never> {
  const res = await supabase
    .from('shifts')
    .select('id, updated_at')
    .eq('restaurant_id', restaurantId)
    .eq('id', shiftId)
    .maybeSingle();
  const row = must<{ updated_at: string } | null>(res, 'shift');
  if (!row) return fail('SHIFT_NOT_FOUND', `No shift ${shiftId} in this restaurant.`);
  if (!sameInstant(row.updated_at, u)) {
    return fail('STALE_PREVIEW', 'The shift changed after the preview. Run the preview again.');
  }
  return fail('TOOL_PERMISSION_DENIED', 'You do not have permission to change this shift.');
}

/** The answer of `functions.invoke`, in the form of `notifyStatusFrom`. */
async function invokeNotify(supabase: Client, changeLogId: string): Promise<NotifyAnswer> {
  try {
    const { data, error } = await supabase.functions.invoke('notify-shift-changed', { body: { changeLogId } });
    if (!error) return { httpStatus: 200, body: data };
    const context = (error as { context?: unknown }).context;
    if (!(context instanceof Response)) return { thrown: error };
    let body: unknown = null;
    try {
      body = await context.json();
    } catch {
      body = null;
    }
    return { httpStatus: context.status, body };
  } catch (thrown) {
    return { thrown };
  }
}

/** D2: the exact change log row of this write. Null when there is none. */
async function findChangeLogId(
  supabase: Client,
  restaurantId: string,
  shiftId: string,
  tool: ScheduleWriteToolName,
  committedAt: string,
): Promise<string | null> {
  const base = supabase
    .from('schedule_change_logs')
    .select('id, before_data')
    .eq('restaurant_id', restaurantId)
    .eq('shift_id', shiftId);
  if (tool === 'update_shift') {
    const res = await base.eq('change_type', 'updated').eq('changed_at', committedAt).limit(1);
    const rows = must<{ id: string }[] | null>(res, 'change log') ?? [];
    return rows[0]?.id ?? null;
  }
  const res = await base.eq('change_type', 'deleted');
  const rows = must<{ id: string; before_data: { updated_at?: unknown } | null }[] | null>(res, 'change log') ?? [];
  return rows.find((r) => sameInstant(r.before_data?.updated_at, committedAt))?.id ?? null;
}

const duplicate = (row: ShiftForWrite): never => {
  const err = new ShiftWriteError('DUPLICATE_SHIFT', `The shift ${row.id} exists with this employee, start, and end.`);
  err.shift = row;
  throw err;
};

/** The confirm of `create_shift` (D8). It inserts a draft with the id from the token. Nobody gets a notification. */
async function confirmCreate(supabase: Client, ctx: PreviewContext, args: Record<string, unknown>): Promise<ShiftWriteResult> {
  const { restaurantId } = ctx;
  const notify = requireNotify(args);
  await tokenUpdatedAt(ctx, 'create_shift', args);
  const { after } = await checkCreate(supabase, ctx, args);
  const id = createdShiftId(args.preview_token as string);

  // One transaction: an advisory lock for the employee, the copy check, then
  // the INSERT. So two confirms from two previews cannot both insert.
  const res = await supabase.rpc('mcp_create_draft_shift', {
    p_id: id,
    p_restaurant_id: restaurantId,
    p_employee_id: after.employee_id,
    p_start: after.start_time,
    p_end: after.end_time,
    p_break_duration: after.break_duration,
    p_position: after.position,
    p_notes: after.notes,
  });
  const out = must<{ status?: string; shift_id?: string } | null>(res, 'shift insert');
  if (out?.status === 'duplicate' && typeof out.shift_id === 'string') {
    // The id of the token (a replay) or of a not-cancelled copy from another path.
    return duplicate(await loadShiftForWrite(supabase, restaurantId, out.shift_id));
  }
  if (out?.status !== 'created') throw new Error('mcp_create_draft_shift: unexpected result');
  return {
    action: 'create_shift',
    changed: true,
    shift_id: id,
    notification: { status: notifyStatusWithoutCall({ published: false, notify }), notified: [] },
  };
}

/** The confirm of a shift write. It writes the shift and notifies by design D2. */
export async function confirmShiftWrite(
  supabase: Client,
  ctx: PreviewContext,
  tool: ScheduleWriteToolName,
  args: Record<string, unknown>,
): Promise<ShiftWriteResult> {
  if (tool === 'create_shift') return confirmCreate(supabase, ctx, args);
  const { restaurantId, tz } = ctx;
  const { shiftId, notify } = requireTarget(args);
  const u = (await tokenUpdatedAt(ctx, tool, args)) as string;

  let row: { employee_id: string; is_published: boolean } | undefined;
  let beforeEmployeeId: string;
  let tradeIds: string[] = [];
  if (tool === 'update_shift') {
    const shift = await loadShiftForWrite(supabase, restaurantId, shiftId);
    // A newer row than the preview: give STALE_PREVIEW before the checks against it.
    if (!sameInstant(shift.updated_at, u)) return triageZeroRows(supabase, restaurantId, shiftId, u);
    beforeEmployeeId = shift.employee_id;
    // D1 step 4: check the interval and the employee again.
    const after = resolveAfter(shift, args, tz);
    if (args.employee_id !== undefined) {
      requireActive(await loadEmployees(supabase, restaurantId, [after.employee_id]), after.employee_id);
    }
    // D4: the trades that a change of employee cancels. Read before the write.
    if (after.employee_id !== shift.employee_id) {
      tradeIds = (await loadOpenTrades(supabase, restaurantId, [shiftId])).map((t) => t.id);
    }
    const values: Record<string, unknown> = {};
    for (const key of Object.keys(changeArgsOf(args)) as (typeof CHANGE_FIELDS)[number][]) {
      values[COLUMN_OF[key]] = after[COLUMN_OF[key]];
    }
    const recurring = shift.is_recurring || shift.recurrence_parent_id !== null;
    const res = await supabase
      .from('shifts')
      .update(recurring ? { ...values, ...DETACH } : values)
      .eq('id', shiftId)
      .eq('restaurant_id', restaurantId)
      .eq('updated_at', u)
      .select(SHIFT_WRITE_COLUMNS);
    row = (must<ShiftForWrite[] | null>(res, 'shift update') ?? [])[0];
  } else {
    const res = await supabase
      .from('shifts')
      .delete()
      .eq('id', shiftId)
      .eq('restaurant_id', restaurantId)
      .eq('updated_at', u)
      .select('id, employee_id, is_published');
    row = (must<{ employee_id: string; is_published: boolean }[] | null>(res, 'shift delete') ?? [])[0];
    beforeEmployeeId = row?.employee_id ?? '';
  }
  if (!row) return triageZeroRows(supabase, restaurantId, shiftId, u);

  const committed = row;
  // The write is done. sendWithdrawnNotices never throws.
  const tradeNotices = tradeIds.length > 0 ? await sendWithdrawnNotices(supabase, restaurantId, tradeIds) : null;
  const recipients = previewRecipients({
    published: committed.is_published,
    notify,
    op: tool === 'delete_shift' ? 'delete' : 'update',
    beforeEmployeeId,
    afterEmployeeId: tool === 'update_shift' ? committed.employee_id : null,
  });
  const done = (status: NotifyStatus, notified: ShiftWriteResult['notification']['notified']): ShiftWriteResult => ({
    action: tool,
    changed: true,
    shift_id: shiftId,
    notification:
      status === 'partial' ? { status, notified, note: PARTIAL_NOTE }
        : status === 'no_channel' ? { status, notified, note: NO_CHANNEL_NOTE }
          : { status, notified },
    ...(tradeNotices ? { trade_notices: tradeNotices } : {}),
  });
  if (recipients.length === 0) {
    return done(notifyStatusWithoutCall({ published: committed.is_published, notify }), []);
  }

  // The write is done. A failure from here on gives `failed` and never undoes the write.
  let names = new Map<string, EmployeeInfo>();
  let status: NotifyStatus = 'failed';
  try {
    const committedAt = tool === 'update_shift' ? (committed as ShiftForWrite).updated_at : u;
    // The names only label the recipients. A failed name read must not stop the notification.
    const [loaded, changeLogId] = await Promise.all([
      loadEmployees(supabase, restaurantId, recipients.map((r) => r.employeeId)).catch(() => names),
      findChangeLogId(supabase, restaurantId, shiftId, tool, committedAt),
    ]);
    names = loaded;
    if (changeLogId) status = notifyStatusFrom(await invokeNotify(supabase, changeLogId));
  } catch {
    status = 'failed';
  }
  return done(status, namedRecipients(recipients, names));
}

export type ScheduleToolResult =
  | { ok: true; data: ShiftWritePreview | ShiftWriteResult | SimulationResult }
  | { ok: false; error: { code: ShiftWriteErrorCode; message: string; shift?: ShiftForWrite } };

/**
 * The dispatch of the 4 schedule tools. `confirmed: true` writes. Any other
 * call of a write tool gives the preview, which writes nothing. A
 * `ShiftWriteError` becomes `{ ok: false, error }`. Other errors go to the caller.
 */
export async function runScheduleWriteTool(
  supabase: Client,
  ctx: PreviewContext,
  toolName: string,
  args: Record<string, unknown>,
): Promise<ScheduleToolResult> {
  try {
    if (toolName === 'simulate_schedule_change') {
      return { ok: true, data: await simulateScheduleChange(supabase, ctx, args) };
    }
    if (!isScheduleWriteTool(toolName)) fail('INVALID_ARGUMENTS', `${toolName} is not a schedule tool.`);
    const data = args.confirmed === true && args.preview !== true
      ? await confirmShiftWrite(supabase, ctx, toolName, args)
      : await buildPreview(supabase, ctx, toolName, args);
    return { ok: true, data };
  } catch (err) {
    if (!(err instanceof ShiftWriteError)) throw err;
    return {
      ok: false,
      error: { code: err.code, message: err.message, ...(err.shift ? { shift: err.shift } : {}) },
    };
  }
}
