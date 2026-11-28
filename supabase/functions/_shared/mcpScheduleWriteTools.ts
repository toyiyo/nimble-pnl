/**
 * MCP shift write tools: the load and the preview of `update_shift`,
 * `delete_shift`, and `create_shift` (design sections 3 and 4, D8).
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
import { fetchLaborEmployees } from './labor/loaderQuery.ts';
import { addDaysToDateStr, toBusinessDay, weekStartDateStr, businessDayRangeToInstants } from './labor/restaurantClock.ts';
import type { LaborShift } from './labor/types.ts';
import {
  diffConflicts,
  hourLimitConflict,
  laborDelta,
  checkPreviewToken,
  createdShiftId,
  makePreviewToken,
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
import { findShiftWarnings } from './shiftWarnings.ts';
import { isScheduleWriteTool } from './mcpScheduleWriteToolDefs.ts';

export {
  SCHEDULE_WRITE_TOOL_DEFINITIONS,
  SCHEDULE_WRITE_TOOL_NAMES,
  isMcpOnlyTool,
  isScheduleWriteTool,
  type ScheduleWriteToolName,
} from './mcpScheduleWriteToolDefs.ts';
import { hasPayRatesCapability, hasPosSalesCapability } from './tools-registry.ts';

// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Client = any;

export type ShiftWriteTool = 'update_shift' | 'delete_shift' | 'create_shift';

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

const fail = (code: ShiftWriteErrorCode, message: string): never => {
  throw new ShiftWriteError(code, message);
};

function must<T>(res: { data: T | null; error: { message: string } | null }, label: string): T {
  if (res.error) throw new Error(`Failed to fetch ${label}: ${res.error.message}`);
  return res.data as T;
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

/** The token input for a call. The preview and the confirm use this one function. */
export function previewTokenInputFor(
  restaurantId: string,
  tool: ShiftWriteTool,
  args: Record<string, unknown>,
  updatedAt: string | null,
): PreviewTokenInput {
  if (tool === 'create_shift') {
    // D8: the token of a create hashes the args only.
    return { restaurantId, tool, shiftId: null, updatedAt: null, args: changeArgsOf(args), notify: args.notify === true };
  }
  return {
    restaurantId,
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

interface ShiftSide {
  employee_id: string;
  start_time: string;
  end_time: string;
  break_duration: number | null;
  position: string | null;
  notes: string | null;
}

/** Checks the args and gives the shift after the change. */
function resolveAfter(shift: ShiftSide, args: Record<string, unknown>, tz: string): ShiftSide {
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
    return v as string | null;
  };
  const brk = change.break;
  if (brk !== undefined && !(Number.isInteger(brk) && (brk as number) >= 0)) {
    fail('INVALID_ARGUMENTS', 'break must be a whole number of minutes, 0 or more.');
  }
  const employee = change.employee_id;
  if (employee !== undefined && (typeof employee !== 'string' || employee === '')) {
    fail('INVALID_ARGUMENTS', 'employee_id must be a string.');
  }
  const after: ShiftSide = {
    employee_id: (employee as string | undefined) ?? shift.employee_id,
    start_time: time('start', shift.start_time),
    end_time: time('end', shift.end_time),
    break_duration: (brk as number | undefined) ?? shift.break_duration,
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

interface EmployeeInfo {
  id: string;
  name: string;
  date_of_birth: string | null;
  is_minor: boolean | null;
  is_active: boolean;
}

async function loadEmployees(supabase: Client, restaurantId: string, ids: string[]): Promise<Map<string, EmployeeInfo>> {
  const res = await supabase
    .from(EMPLOYEE_LABOR_SOURCE)
    .select('id, name, date_of_birth, is_minor, is_active')
    .eq('restaurant_id', restaurantId)
    .in('id', ids);
  const rows = must<EmployeeInfo[] | null>(res, 'employees') ?? [];
  return new Map(rows.map((r) => [r.id, r]));
}

const DAY_MS = 86_400_000;

/** The shifts of the employees from 8 days before to 8 days after the change: the week plus neighbors. */
async function loadWindowShifts(
  supabase: Client,
  restaurantId: string,
  employeeIds: string[],
  times: string[],
): Promise<(HourShift & { id: string })[]> {
  const ms = times.map((t) => Date.parse(t));
  const from = new Date(Math.min(...ms) - 8 * DAY_MS).toISOString();
  const to = new Date(Math.max(...ms) + 8 * DAY_MS).toISOString();
  const res = await supabase
    .from('shifts')
    .select('id, employee_id, start_time, end_time, break_duration, status')
    .eq('restaurant_id', restaurantId)
    .in('employee_id', employeeIds)
    .neq('status', 'cancelled')
    .gte('start_time', from)
    .lte('start_time', to)
    .order('start_time', { ascending: true });
  return must<(HourShift & { id: string })[] | null>(res, 'window shifts') ?? [];
}

interface Slot {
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
 * and at most `RPC_LIMIT` RPCs run at one time (D6).
 */
async function rpcConflicts(supabase: Client, restaurantId: string, slots: Slot[]) {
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
function shiftSetConflicts(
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
async function loadOpenTrades(supabase: Client, restaurantId: string, shiftIds: string[]) {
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
interface LaborChange {
  id: string;
  before: ShiftSide | null;
  after: ShiftSide | null;
}

/** The labor change of each touched day (D7), behind `view:pay_rates` and `view:pos_sales`. */
async function loadLabor(supabase: Client, ctx: PreviewContext, changed: LaborChange[]): Promise<LaborDeltaDay[] | Hidden> {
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

  const sides = changed.flatMap((c) => [c.before, c.after]).filter((s): s is ShiftSide => s !== null);
  const days = [...new Set(sides.map((s) => toBusinessDay(s.start_time, tz)))].sort();
  const { start, end } = businessDayRangeToInstants(days[0], days[days.length - 1], tz);
  const today = toBusinessDay(now, tz);
  const [shiftsRes, employees, sales] = await Promise.all([
    supabase
      .from('shifts')
      .select('id, employee_id, start_time, end_time, break_duration')
      .eq('restaurant_id', restaurantId)
      .neq('status', 'cancelled')
      .gte('start_time', start.toISOString())
      .lte('start_time', end.toISOString()),
    fetchLaborEmployees(supabase, restaurantId),
    supabase.rpc('get_hourly_sales_pattern', {
      p_restaurant_id: restaurantId,
      p_start_date: addDaysToDateStr(today, -settings.lookback_weeks * 7),
      p_end_date: today,
      p_interval_minutes: 60,
      p_view: 'by_date',
    }),
  ]);
  const dayShifts = must<(LaborShift & { id: string })[] | null>(shiftsRes, 'day shifts') ?? [];
  const salesData = must<{ days?: { date: string; day_total: unknown }[] } | null>(sales, 'sales pattern');
  const rows = (salesData?.days ?? []).map((d) => ({ sale_date: d.date, total_price: Number(d.day_total) || 0 }));
  const changedIds = new Set(changed.map((c) => c.id));
  const others = dayShifts.filter((s) => !changedIds.has(s.id));
  const asLabor = (s: ShiftSide): LaborShift => ({
    employee_id: s.employee_id,
    start_time: s.start_time,
    end_time: s.end_time,
    break_duration: s.break_duration ?? 0,
  });
  return laborDelta({
    shiftsBefore: [...others, ...changed.flatMap((c) => (c.before ? [asLabor(c.before)] : []))],
    shiftsAfter: [...others, ...changed.flatMap((c) => (c.after ? [asLabor(c.after)] : []))],
    employees: employees.rows,
    days,
    tz,
    projectedSalesByDay: projectDailySales(rows, days, { excludeDate: today }),
    targetPct: settings.target_labor_pct,
  });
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
  action: ShiftWriteTool;
  preview: true;
  preview_token: string;
  shift_id: string;
  published: boolean;
  tz: string;
  /** Null for a create. */
  before: PreviewSide | null;
  after: PreviewSide | null;
  notifications: { will_notify: { id: string; name: string | null; role: string }[]; note: string | null };
  conflicts: MarkedConflict[];
  labor: LaborDeltaDay[] | Hidden;
}

function previewSide(s: ShiftSide, tz: string, employees: Map<string, EmployeeInfo>): PreviewSide {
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

/** Checks the args of `create_shift` and the employee. The preview and the confirm use it. */
async function checkCreate(supabase: Client, ctx: PreviewContext, args: Record<string, unknown>) {
  if (typeof args.notify !== 'boolean') fail('INVALID_ARGUMENTS', 'notify must be true or false.');
  const after = resolveCreate(args, ctx.tz);
  const employees = await loadEmployees(supabase, ctx.restaurantId, [after.employee_id]);
  if (employees.get(after.employee_id)?.is_active !== true) {
    fail('EMPLOYEE_NOT_FOUND', `No active employee ${after.employee_id} in this restaurant.`);
  }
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
  const previewToken = await makePreviewToken(previewTokenInputFor(restaurantId, 'create_shift', args, null));
  const shiftId = createdShiftId(previewToken);
  const [window, rpcFor, labor] = await Promise.all([
    loadWindowShifts(supabase, restaurantId, [after.employee_id], [after.start_time, after.end_time]),
    rpcConflicts(supabase, restaurantId, [after]),
    loadLabor(supabase, ctx, [{ id: shiftId, before: null, after }]),
  ]);
  const weekStart = weekStartDateStr(toBusinessDay(after.start_time, tz));
  const set = [...window, { id: shiftId, status: 'scheduled', ...after }];
  const conflicts = [
    ...shiftSetConflicts(set, shiftId, employees, [{ employeeId: after.employee_id, weekStart }], tz),
    ...rpcFor(after, shiftId),
  ];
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
    conflicts: diffConflicts([], conflicts),
    labor,
  };
}

/** The `open_trade` conflict of a trade. It is after-only, so it shows `new: true` (D6). */
function tradeConflict(t: { id: string; status: string }, holderId: string, shiftId: string, isDelete: boolean): ShiftConflict {
  return {
    type: 'open_trade',
    employee_id: holderId,
    other_id: t.id,
    shift_id: shiftId,
    detail: isDelete
      ? `the delete also deletes the ${t.status} trade ${t.id}`
      : `the ${t.status} trade ${t.id} stays with the current holder`,
  };
}

/** The preview result of design section 4. */
export async function buildPreview(
  supabase: Client,
  ctx: PreviewContext,
  tool: ShiftWriteTool,
  args: Record<string, unknown>,
): Promise<ShiftWritePreview> {
  if (tool === 'create_shift') return buildCreatePreview(supabase, ctx, args);
  const { restaurantId, tz } = ctx;
  if (typeof args.shift_id !== 'string' || args.shift_id === '') fail('INVALID_ARGUMENTS', 'shift_id is required.');
  if (typeof args.notify !== 'boolean') fail('INVALID_ARGUMENTS', 'notify must be true or false.');
  const shiftId = args.shift_id as string;
  const notify = args.notify as boolean;

  const shift = await loadShiftForWrite(supabase, restaurantId, shiftId);
  const before: ShiftSide = shift;
  const after = tool === 'update_shift' ? resolveAfter(shift, args, tz) : null;
  if (tool === 'delete_shift' && (await hasSeriesChildren(supabase, restaurantId, shiftId))) {
    fail('SERIES_PARENT', 'This shift is the parent of a series. Use the Scheduling page to delete a series.');
  }

  const employeeIds = [...new Set([before.employee_id, ...(after ? [after.employee_id] : [])])];
  const employees = await loadEmployees(supabase, restaurantId, employeeIds);
  if (after && args.employee_id !== undefined && employees.get(after.employee_id)?.is_active !== true) {
    fail('EMPLOYEE_NOT_FOUND', `No active employee ${after.employee_id} in this restaurant.`);
  }

  const sides = [before, ...(after ? [after] : [])];
  const [window, trades, rpcFor, labor] = await Promise.all([
    loadWindowShifts(supabase, restaurantId, employeeIds, sides.flatMap((s) => [s.start_time, s.end_time])),
    loadOpenTrades(supabase, restaurantId, [shiftId]),
    rpcConflicts(supabase, restaurantId, sides),
    loadLabor(supabase, ctx, [{ id: shiftId, before, after }]),
  ]);

  const row = (s: ShiftSide) => ({ id: shiftId, status: shift.status, ...s });
  const others = window.filter((s) => s.id !== shiftId);
  const setBefore = [...others, row(before)];
  const setAfter = after ? [...others, row(after)] : others;
  const weeks = [
    ...new Map(
      sides.map((s) => {
        const weekStart = weekStartDateStr(toBusinessDay(s.start_time, tz));
        return [`${s.employee_id}|${weekStart}`, { employeeId: s.employee_id, weekStart }];
      }),
    ).values(),
  ];
  const conflictsBefore = [...shiftSetConflicts(setBefore, shiftId, employees, weeks, tz), ...rpcFor(before, shiftId)];
  const conflictsAfter = [
    ...shiftSetConflicts(setAfter, shiftId, employees, weeks, tz),
    ...(after ? rpcFor(after, shiftId) : []),
    ...trades.map((t) => tradeConflict(t, before.employee_id, shiftId, tool === 'delete_shift')),
  ];

  const nameOf = (id: string) => employees.get(id)?.name ?? null;
  const side = (s: ShiftSide) => previewSide(s, tz, employees);
  const recipients = previewRecipients({
    published: shift.is_published,
    notify,
    op: tool === 'delete_shift' ? 'delete' : 'update',
    beforeEmployeeId: before.employee_id,
    afterEmployeeId: after?.employee_id ?? null,
  });
  const note = !shift.is_published
    ? DRAFT_NOTE
    : notify
      ? null
      : 'notify is false. Nobody gets a notification.';

  const token = previewTokenInputFor(restaurantId, tool, args, shift.updated_at);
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
      will_notify: recipients.map((r) => ({ id: r.employeeId, name: nameOf(r.employeeId), role: r.role })),
      note,
    },
    conflicts: diffConflicts(conflictsBefore, conflictsAfter),
    labor,
  };
}

// ---------------------------------------------------------------------------
// Simulate (design D6, D9)
// ---------------------------------------------------------------------------

/** The most changes that one `simulate_schedule_change` call takes (D9). */
export const MAX_SIMULATED_CHANGES = 20;

const TOOL_OF: Record<string, ShiftWriteTool> = {
  create: 'create_shift',
  update: 'update_shift',
  delete: 'delete_shift',
};

export interface SimulatedChange {
  index: number;
  action: ShiftWriteTool;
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
  action: ShiftWriteTool;
  id: string;
  published: boolean;
  status: string;
  before: ShiftSide | null;
  after: ShiftSide | null;
  /** True when the step sets the employee, so the employee must be active. */
  checkEmployee: boolean;
}

const sideOf = (r: ShiftForWrite): ShiftSide => ({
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
    const action = TOOL_OF[c.action as string];
    if (action === 'create_shift') {
      return {
        action,
        id: `simulated-${i + 1}`,
        published: false,
        status: 'scheduled',
        before: null,
        after: resolveCreate(c, tz),
        checkEmployee: true,
      };
    }
    const id = c.shift_id as string;
    const before = current.get(id) ?? fail('INVALID_ARGUMENTS', `change ${i + 1}: an earlier change deletes shift ${id}.`);
    const after = action === 'update_shift' ? resolveAfter(before, c, tz) : null;
    current.set(id, after);
    const row = originals.get(id)!;
    return { action, id, published: row.is_published, status: row.status, before, after, checkEmployee: c.employee_id !== undefined };
  });
}

/** Reads the target shifts in one read. A missing or cross-restaurant id gives `SHIFT_NOT_FOUND`. */
async function loadTargets(supabase: Client, restaurantId: string, ids: string[]): Promise<Map<string, ShiftForWrite>> {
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
    if (typeof c !== 'object' || c === null || !TOOL_OF[c.action as string]) {
      fail('INVALID_ARGUMENTS', `change ${i + 1}: action must be create, update, or delete.`);
    }
    if (c.action !== 'create' && (typeof c.shift_id !== 'string' || c.shift_id === '')) {
      fail('INVALID_ARGUMENTS', `change ${i + 1}: shift_id is required.`);
    }
  });

  const ids = [...new Set(changes.filter((c) => c.action !== 'create').map((c) => c.shift_id as string))];
  const originals = await loadTargets(supabase, restaurantId, ids);
  const steps = applyChanges(changes, originals, tz);

  const allSides = [...[...originals.values()].map(sideOf), ...steps.flatMap((s) => [s.before, s.after])].filter(
    (s): s is ShiftSide => s !== null,
  );
  const employeeIds = [...new Set(allSides.map((s) => s.employee_id))];
  const employees = await loadEmployees(supabase, restaurantId, employeeIds);
  for (const step of steps) {
    if (step.checkEmployee && step.after && employees.get(step.after.employee_id)?.is_active !== true) {
      fail('EMPLOYEE_NOT_FOUND', `No active employee ${step.after.employee_id} in this restaurant.`);
    }
  }

  const finalOf = new Map<string, ShiftSide | null>(steps.map((s) => [s.id, s.after]));
  const laborChanges: LaborChange[] = [...finalOf].map(([id, after]) => {
    const row = originals.get(id);
    return { id, before: row ? sideOf(row) : null, after };
  });
  const slots = steps.flatMap((s) => [s.before, s.after]).filter((s): s is ShiftSide => s !== null);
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
    const sides = [step.before, step.after].filter((s): s is ShiftSide => s !== null);
    const weeks = [
      ...new Map(
        sides.map((s) => {
          const weekStart = weekStartDateStr(toBusinessDay(s.start_time, tz));
          return [`${s.employee_id}|${weekStart}`, { employeeId: s.employee_id, weekStart }];
        }),
      ).values(),
    ];
    const conflictsBefore = step.before
      ? [...shiftSetConflicts(setBefore, step.id, employees, weeks, tz), ...rpcFor(step.before, step.id)]
      : [];
    const conflictsAfter = [
      ...shiftSetConflicts(setAfter, step.id, employees, weeks, tz),
      ...(step.after ? rpcFor(step.after, step.id) : []),
      ...(step.before
        ? trades
            .filter((t) => t.offered_shift_id === step.id)
            .map((t) => tradeConflict(t, step.before!.employee_id, step.id, step.action === 'delete_shift'))
        : []),
    ];
    return {
      index: i + 1,
      action: step.action,
      shift_id: step.id,
      published: step.published,
      before: step.before ? previewSide(step.before, tz, employees) : null,
      after: step.after ? previewSide(step.after, tz, employees) : null,
      conflicts: diffConflicts(conflictsBefore, conflictsAfter),
    };
  });
  return { simulated: true, tz, changes: out, labor };
}

// ---------------------------------------------------------------------------
// Confirm (design D1, D2, D9)
// ---------------------------------------------------------------------------

export interface ShiftWriteResult {
  action: ShiftWriteTool;
  changed: true;
  shift_id: string;
  notification: { status: NotifyStatus; notified: { id: string; name: string | null; role: string }[] };
}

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
  restaurantId: string,
  tool: ShiftWriteTool,
  args: Record<string, unknown>,
): Promise<string | null> {
  const token = args.preview_token;
  if (typeof token !== 'string' || token === '') {
    return fail('PREVIEW_REQUIRED', 'Call the tool with preview: true first, then confirm with its preview_token.');
  }
  const u = readPreviewToken(token)?.updatedAt;
  const shapeOk = tool === 'create_shift' ? u === null : typeof u === 'string';
  const ok = shapeOk && (await checkPreviewToken(token, previewTokenInputFor(restaurantId, tool, args, u ?? null))) === 'ok';
  if (!ok) return fail('PREVIEW_MISMATCH', 'The args are not the args of the preview. Run the preview again.');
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
  tool: ShiftWriteTool,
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
  if (typeof args.notify !== 'boolean') fail('INVALID_ARGUMENTS', 'notify must be true or false.');
  await tokenUpdatedAt(restaurantId, 'create_shift', args);
  const { after } = await checkCreate(supabase, ctx, args);
  const id = createdShiftId(args.preview_token as string);

  // A copy from another path: a not-cancelled shift with the same employee, start, and end.
  const copyRes = await supabase
    .from('shifts')
    .select(SHIFT_WRITE_COLUMNS)
    .eq('restaurant_id', restaurantId)
    .eq('employee_id', after.employee_id)
    .eq('start_time', after.start_time)
    .eq('end_time', after.end_time)
    .neq('status', 'cancelled')
    .limit(1);
  const copy = (must<ShiftForWrite[] | null>(copyRes, 'duplicate check') ?? [])[0];
  if (copy) return duplicate(copy);

  const res = await supabase
    .from('shifts')
    .insert({
      id,
      restaurant_id: restaurantId,
      ...after,
      is_published: false,
      locked: false,
      source: 'manual',
      status: 'scheduled',
    })
    .select(SHIFT_WRITE_COLUMNS);
  if (res.error?.code === '23505') {
    // A replay of the same confirm: the id from the token exists.
    return duplicate(await loadShiftForWrite(supabase, restaurantId, id));
  }
  must(res, 'shift insert');
  return {
    action: 'create_shift',
    changed: true,
    shift_id: id,
    notification: { status: notifyStatusWithoutCall({ published: false, notify: args.notify as boolean }), notified: [] },
  };
}

/** The confirm of a shift write. It writes the shift and notifies by design D2. */
export async function confirmShiftWrite(
  supabase: Client,
  ctx: PreviewContext,
  tool: ShiftWriteTool,
  args: Record<string, unknown>,
): Promise<ShiftWriteResult> {
  if (tool === 'create_shift') return confirmCreate(supabase, ctx, args);
  const { restaurantId, tz } = ctx;
  if (typeof args.shift_id !== 'string' || args.shift_id === '') fail('INVALID_ARGUMENTS', 'shift_id is required.');
  if (typeof args.notify !== 'boolean') fail('INVALID_ARGUMENTS', 'notify must be true or false.');
  const shiftId = args.shift_id as string;
  const notify = args.notify as boolean;
  const u = (await tokenUpdatedAt(restaurantId, tool, args)) as string;

  let row: { employee_id: string; is_published: boolean } | undefined;
  let beforeEmployeeId: string;
  if (tool === 'update_shift') {
    const shift = await loadShiftForWrite(supabase, restaurantId, shiftId);
    beforeEmployeeId = shift.employee_id;
    // D1 step 4: check the interval and the employee again.
    const after = resolveAfter(shift, args, tz);
    if (args.employee_id !== undefined) {
      const employees = await loadEmployees(supabase, restaurantId, [after.employee_id]);
      if (employees.get(after.employee_id)?.is_active !== true) {
        fail('EMPLOYEE_NOT_FOUND', `No active employee ${after.employee_id} in this restaurant.`);
      }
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
    notification: { status, notified },
  });
  if (recipients.length === 0) {
    return done(notifyStatusWithoutCall({ published: committed.is_published, notify }), []);
  }

  // The write is done. A failure from here on gives `failed` and never undoes the write.
  let names = new Map<string, EmployeeInfo>();
  let status: NotifyStatus = 'failed';
  try {
    names = await loadEmployees(supabase, restaurantId, recipients.map((r) => r.employeeId));
    const committedAt = tool === 'update_shift' ? (committed as ShiftForWrite).updated_at : u;
    const changeLogId = await findChangeLogId(supabase, restaurantId, shiftId, tool, committedAt);
    if (changeLogId) status = notifyStatusFrom(await invokeNotify(supabase, changeLogId));
  } catch {
    status = 'failed';
  }
  return done(
    status,
    recipients.map((r) => ({ id: r.employeeId, name: names.get(r.employeeId)?.name ?? null, role: r.role })),
  );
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
    const tool = toolName as ShiftWriteTool;
    const data = args.confirmed === true && args.preview !== true
      ? await confirmShiftWrite(supabase, ctx, tool, args)
      : await buildPreview(supabase, ctx, tool, args);
    return { ok: true, data };
  } catch (err) {
    if (!(err instanceof ShiftWriteError)) throw err;
    return {
      ok: false,
      error: { code: err.code, message: err.message, ...(err.shift ? { shift: err.shift } : {}) },
    };
  }
}
