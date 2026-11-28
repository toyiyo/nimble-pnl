/**
 * MCP shift write tools: the load and the preview of `update_shift` and
 * `delete_shift` (design sections 3 and 4).
 *
 * The preview reads the shift, the employees, the shifts of a window around
 * the change, the conflict RPCs, the open trades, and the labor inputs. It
 * writes nothing. The pure rules are in `mcpScheduleWritePreview.ts`.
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
  makePreviewToken,
  previewRecipients,
  resolveInputTime,
  showTime,
  warningsToConflicts,
  weeklyHours,
  type HourShift,
  type LaborDeltaDay,
  type MarkedConflict,
  type PreviewTokenInput,
  type ShiftConflict,
} from './mcpScheduleWritePreview.ts';
import { findShiftWarnings } from './shiftWarnings.ts';
import { hasPayRatesCapability, hasPosSalesCapability } from './tools-registry.ts';

// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Client = any;

export type ShiftWriteTool = 'update_shift' | 'delete_shift';

export type ShiftWriteErrorCode =
  | 'INVALID_ARGUMENTS'
  | 'SHIFT_NOT_FOUND'
  | 'EMPLOYEE_NOT_FOUND'
  | 'SERIES_PARENT';

export class ShiftWriteError extends Error {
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
  updatedAt: string,
): PreviewTokenInput {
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
function resolveAfter(shift: ShiftForWrite, args: Record<string, unknown>, tz: string): ShiftSide {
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

/** The time-off and availability conflicts of each slot. Duplicate slots run once (D6). */
async function rpcConflicts(supabase: Client, restaurantId: string, shiftId: string, slots: Slot[]) {
  const keyOf = (s: Slot) => JSON.stringify([s.employee_id, s.start_time, s.end_time]);
  const unique = new Map(slots.map((s) => [keyOf(s), s]));
  const answers = new Map<string, ShiftConflict[]>();
  await Promise.all(
    [...unique.entries()].map(async ([key, s]) => {
      const [timeOff, avail] = await Promise.all([
        supabase.rpc('check_timeoff_conflict', {
          p_employee_id: s.employee_id,
          p_start_time: s.start_time,
          p_end_time: s.end_time,
        }),
        supabase.rpc('check_availability_conflict', {
          p_employee_id: s.employee_id,
          p_restaurant_id: restaurantId,
          p_start_time: s.start_time,
          p_end_time: s.end_time,
        }),
      ]);
      const out: ShiftConflict[] = [];
      for (const r of (must<Record<string, unknown>[] | null>(timeOff, 'time off conflicts') ?? [])) {
        out.push({
          type: 'time_off',
          employee_id: s.employee_id,
          other_id: (r.time_off_id as string | undefined) ?? null,
          shift_id: shiftId,
          detail: `${r.status} time off from ${r.start_date} to ${r.end_date}`,
        });
      }
      for (const r of (must<Record<string, unknown>[] | null>(avail, 'availability conflicts') ?? [])) {
        out.push({
          type: 'availability',
          employee_id: s.employee_id,
          other_id: null,
          shift_id: shiftId,
          detail: String(r.message ?? 'outside availability'),
        });
      }
      answers.set(key, out);
    }),
  );
  return (s: Slot) => answers.get(keyOf(s)) ?? [];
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

async function loadOpenTrades(supabase: Client, restaurantId: string, shiftId: string) {
  const res = await supabase
    .from('shift_trades')
    .select('id, status')
    .eq('restaurant_id', restaurantId)
    .eq('offered_shift_id', shiftId)
    .in('status', ['open', 'pending_approval']);
  return must<{ id: string; status: string }[] | null>(res, 'shift trades') ?? [];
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

/** The labor change of each touched day (D7), behind `view:pay_rates` and `view:pos_sales`. */
async function loadLabor(
  supabase: Client,
  ctx: PreviewContext,
  shiftId: string,
  before: ShiftSide,
  after: ShiftSide | null,
): Promise<LaborDeltaDay[] | Hidden> {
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

  const days = [...new Set([before, after].filter((s): s is ShiftSide => s !== null).map((s) => toBusinessDay(s.start_time, tz)))].sort();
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
  const others = dayShifts.filter((s) => s.id !== shiftId);
  const asLabor = (s: ShiftSide): LaborShift => ({
    employee_id: s.employee_id,
    start_time: s.start_time,
    end_time: s.end_time,
    break_duration: s.break_duration ?? 0,
  });
  return laborDelta({
    shiftsBefore: [...others, asLabor(before)],
    shiftsAfter: after ? [...others, asLabor(after)] : others,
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
  before: PreviewSide;
  after: PreviewSide | null;
  notifications: { will_notify: { id: string; name: string | null; role: string }[]; note: string | null };
  conflicts: MarkedConflict[];
  labor: LaborDeltaDay[] | Hidden;
}

/** The preview result of design section 4 for `update_shift` or `delete_shift`. */
export async function buildPreview(
  supabase: Client,
  ctx: PreviewContext,
  tool: ShiftWriteTool,
  args: Record<string, unknown>,
): Promise<ShiftWritePreview> {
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
    loadOpenTrades(supabase, restaurantId, shiftId),
    rpcConflicts(supabase, restaurantId, shiftId, sides),
    loadLabor(supabase, ctx, shiftId, before, after),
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
  const conflictsBefore = [...shiftSetConflicts(setBefore, shiftId, employees, weeks, tz), ...rpcFor(before)];
  const conflictsAfter = [
    ...shiftSetConflicts(setAfter, shiftId, employees, weeks, tz),
    ...(after ? rpcFor(after) : []),
    ...trades.map((t): ShiftConflict => ({
      type: 'open_trade',
      employee_id: before.employee_id,
      other_id: t.id,
      shift_id: shiftId,
      detail:
        tool === 'delete_shift'
          ? `the delete also deletes the ${t.status} trade ${t.id}`
          : `the ${t.status} trade ${t.id} stays with the current holder`,
    })),
  ];

  const nameOf = (id: string) => employees.get(id)?.name ?? null;
  const side = (s: ShiftSide): PreviewSide => ({
    employee: { id: s.employee_id, name: nameOf(s.employee_id) },
    start: showTime(s.start_time, tz),
    end: showTime(s.end_time, tz),
    break: s.break_duration,
    position: s.position,
    notes: s.notes,
  });
  const recipients = previewRecipients({
    published: shift.is_published,
    notify,
    op: tool === 'delete_shift' ? 'delete' : 'update',
    beforeEmployeeId: before.employee_id,
    afterEmployeeId: after?.employee_id ?? null,
  });
  const note = !shift.is_published
    ? 'This shift is a draft. Nobody gets a notification.'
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
