/**
 * The MCP week template tools: list_week_templates, get_week_template,
 * update_week_template, and apply_week_template.
 * Design: docs/superpowers/specs/2026-12-06-mcp-web-only-tools-design.md D4.
 *
 * A week template is a row of `schedule_plan_templates`. Its `shifts` JSONB
 * holds restaurant-local wall clocks with a Monday-anchored `day_offset`.
 * The writes call the RPCs of the Week Templates tab:
 * `update_schedule_plan_template` (one compare-and-set UPDATE). The apply
 * plans the week with `planWeek` (weekTemplatePlan.ts) and sends the plan to
 * `apply_week_template_plan`, which locks the restaurant week and checks the
 * expected state again. Design:
 * docs/superpowers/specs/2026-11-28-mcp-week-template-tools-design.md 3.4.
 */

import { addDaysToDateStr, toBusinessDay, weekStartDateStr } from './labor/restaurantClock.ts';
import {
  buildTemplateEntry,
  loadWeekPlanInput,
  planWeek,
  templateWeekBounds,
  WeekPlanLoadError,
  type PlanMode,
  type TemplateSnapshot,
  type WeekPlan,
} from './weekTemplatePlan.ts';
import { canonicalArgsHash } from './mcpShiftTemplateTools.ts';
import { loadEmployees, type EmployeeInfo } from './mcpScheduleWriteTools.ts';
import {
  DAY_NAMES,
  TEMPLATE_MAX_BREAK_MINUTES,
  TEMPLATE_MAX_ENTRIES,
  TEMPLATE_MAX_NAME,
} from './mcpWebToolLimits.ts';
import {
  assertFresh,
  assertFreshBeforeEdit,
  type Client,
  fail,
  failFromRpc,
  hasMappedSqlstate,
  HHMM_RE,
  isPlainObject,
  MAX_TEXT,
  must,
  requireDay,
  requireId,
  runHandler,
  runWriteFlow,
  stampOf,
  type ToolResult,
  type WebToolContext,
} from './mcpWriteFlow.ts';

const DAYS_PER_WEEK = 7;
const STORED_TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
const TEMPLATE_COLUMNS = 'id, name, shifts, shift_count, created_at, updated_at';

export type { TemplateSnapshot };
export { templateWeekBounds };

interface TemplateRow {
  id: string;
  name: string;
  shifts: TemplateSnapshot[];
  shift_count: number;
  created_at: string;
  updated_at: string;
}

/** One shift for `apply_schedule_plan_template`. */
export interface TemplateShiftInsert {
  index: number;
  employee_id: string;
  start_time: string;
  end_time: string;
  break_duration: number;
  position: string;
  notes: string | null;
}

// ---------------------------------------------------------------------------
// Time helpers (port of src/lib/schedulePlanTemplates.ts)
// ---------------------------------------------------------------------------

/** The HH:MM:SS key of a stored time, or the raw text when it is not valid. A read must not fail on it. */
function clockKey(time: string): string {
  const match = STORED_TIME_RE.exec(time);
  return match ? `${match[1]}:${match[2]}:${match[3] ?? '00'}` : time;
}

function isValidDayOffset(snap: TemplateSnapshot): boolean {
  return Number.isInteger(snap.day_offset) && snap.day_offset >= 0 && snap.day_offset < DAYS_PER_WEEK;
}

/**
 * The shifts of a template in the week that starts on `monday`, in `tz`. An
 * entry with a bad `day_offset` is skipped. An end at or before the start ends
 * on the next day. The time math is in `weekTemplatePlan.ts`.
 */
export function buildShiftsFromTemplate(snapshots: TemplateSnapshot[], monday: string, tz: string): TemplateShiftInsert[] {
  const out: TemplateShiftInsert[] = [];
  snapshots.forEach((snap, index) => {
    const entry = buildTemplateEntry(snap, monday, tz);
    if (entry.kind === 'bad_day') return;
    if (entry.kind === 'invalid_time') fail('INVALID_ARGUMENTS', 'This template has an invalid shift time.');
    if (entry.kind === 'dst_no_length') fail('INVALID_ARGUMENTS', `A template shift has no length on ${entry.day} after the DST change.`);
    out.push({
      index,
      employee_id: snap.employee_id,
      start_time: entry.start_time,
      end_time: entry.end_time,
      break_duration: snap.break_duration,
      position: snap.position,
      notes: snap.notes ?? null,
    });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Loaders
// ---------------------------------------------------------------------------

async function loadTemplate(supabase: Client, restaurantId: string, id: string): Promise<TemplateRow> {
  const res = await supabase
    .from('schedule_plan_templates')
    .select(TEMPLATE_COLUMNS)
    .eq('restaurant_id', restaurantId)
    .eq('id', id)
    .maybeSingle();
  const row = must<TemplateRow | null>(res, 'week template');
  if (!row) fail('NOT_FOUND', `No week template ${id} in this restaurant.`);
  return { ...row, shifts: Array.isArray(row.shifts) ? row.shifts : [] };
}

async function loadEmployeeMap(supabase: Client, restaurantId: string, ids: string[]): Promise<Map<string, EmployeeInfo>> {
  const unique = [...new Set(ids)].sort((a, b) => a.localeCompare(b));
  return unique.length === 0 ? new Map() : loadEmployees(supabase, restaurantId, unique);
}

/**
 * A template with more entries than TEMPLATE_MAX_ENTRIES gives
 * INVALID_ARGUMENTS. The limit keeps the preview and the plan in the size
 * limit of the connector.
 */
function requireEntryLimit(count: number): void {
  if (count > TEMPLATE_MAX_ENTRIES) {
    fail('INVALID_ARGUMENTS', `A week template can have at most ${TEMPLATE_MAX_ENTRIES} entries for the connector. This one has ${count}. Use the Week Templates tab.`);
  }
}

// ---------------------------------------------------------------------------
// Entry views and input checks
// ---------------------------------------------------------------------------

const hhmmOf = (time: string): string => time.slice(0, 5);

function entryView(snap: TemplateSnapshot, index: number, employees: Map<string, EmployeeInfo>) {
  const emp = employees.get(snap.employee_id);
  return {
    index,
    day: DAY_NAMES[snap.day_offset] ?? null,
    start: hhmmOf(snap.start_time),
    end: hhmmOf(snap.end_time),
    // Compare the clock values, as buildShiftsFromTemplate does: HH:MM and
    // HH:MM:SS of the same time are equal.
    overnight: clockKey(snap.end_time) <= clockKey(snap.start_time),
    break_minutes: snap.break_duration,
    position: snap.position,
    employee_id: snap.employee_id,
    employee_name: emp?.name ?? snap.employee_name,
    employee_active: emp?.is_active === true,
    notes: snap.notes ?? null,
  };
}

/** Minutes after midnight of a stored time, or null when it is not valid. */
function clockMinutes(time: string): number | null {
  const match = STORED_TIME_RE.exec(time);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

const roundHours = (hours: number): number => Math.round(hours * 100) / 100;

/**
 * The paid hours of one entry: the span minus the break. An end at or before
 * the start goes to the next day, as the apply does. An invalid time gives null.
 */
function entryHours(snap: TemplateSnapshot): number | null {
  const start = clockMinutes(snap.start_time);
  const end = clockMinutes(snap.end_time);
  if (start === null || end === null) return null;
  const span = end > start ? end - start : end + 24 * 60 - start;
  return roundHours(Math.max(0, span - (snap.break_duration ?? 0)) / 60);
}

type EntryView = ReturnType<typeof entryView>;

/** The entries grouped by employee, in first-seen order, with the days sorted by day and start. */
function byEmployeeView(snaps: TemplateSnapshot[], entries: EntryView[]) {
  const groups = new Map<string, { employee_id: string; employee_name: string; employee_active: boolean; hours: number; days: Record<string, unknown>[]; keys: number[][] }>();
  entries.forEach((e, i) => {
    let group = groups.get(e.employee_id);
    if (!group) {
      group = { employee_id: e.employee_id, employee_name: e.employee_name, employee_active: e.employee_active, hours: 0, days: [], keys: [] };
      groups.set(e.employee_id, group);
    }
    const hours = entryHours(snaps[i]);
    group.hours += hours ?? 0;
    group.days.push({
      index: e.index, day: e.day, start: e.start, end: e.end, overnight: e.overnight,
      break_minutes: e.break_minutes, position: e.position, hours,
    });
    group.keys.push([e.day === null ? 7 : snaps[i].day_offset, clockMinutes(snaps[i].start_time) ?? 0, e.index]);
  });
  return [...groups.values()].map(({ keys, days, hours, ...rest }) => {
    const order = days.map((_, i) => i).sort((a, b) => keys[a][0] - keys[b][0] || keys[a][1] - keys[b][1] || keys[a][2] - keys[b][2]);
    return { ...rest, hours: roundHours(hours), days: order.map((i) => days[i]) };
  });
}

type EntryPatch = Partial<Omit<TemplateSnapshot, 'employee_name'>>;

/** Checks the fields of one entry input. `full` requires the fields of a new entry. */
function parseEntry(raw: unknown, where: string, full: boolean): EntryPatch {
  if (!isPlainObject(raw)) fail('INVALID_ARGUMENTS', `${where} must be an object.`);
  const out: EntryPatch = {};
  const has = (key: string) => raw[key] !== undefined;
  if (full) {
    for (const key of ['employee_id', 'day', 'start', 'end', 'position']) {
      if (!has(key)) fail('INVALID_ARGUMENTS', `${where}: ${key} is required.`);
    }
  }
  if (has('employee_id')) out.employee_id = requireId(raw, 'employee_id');
  if (has('day')) {
    const index = DAY_NAMES.indexOf(String(raw.day).toLowerCase() as (typeof DAY_NAMES)[number]);
    if (typeof raw.day !== 'string' || index === -1) fail('INVALID_ARGUMENTS', `${where}: day must be mon to sun.`);
    out.day_offset = index;
  }
  for (const [key, column] of [['start', 'start_time'], ['end', 'end_time']] as const) {
    if (!has(key)) continue;
    if (typeof raw[key] !== 'string' || !HHMM_RE.test(raw[key] as string)) fail('INVALID_ARGUMENTS', `${where}: ${key} must be HH:MM.`);
    out[column] = `${raw[key]}:00`;
  }
  if (has('break_minutes')) {
    const b = raw.break_minutes;
    if (typeof b !== 'number' || !Number.isInteger(b) || b < 0 || b > TEMPLATE_MAX_BREAK_MINUTES) {
      fail('INVALID_ARGUMENTS', `${where}: break_minutes must be a whole number from 0 to ${TEMPLATE_MAX_BREAK_MINUTES}.`);
    }
    out.break_duration = b;
  }
  if (has('position')) {
    const p = raw.position;
    if (typeof p !== 'string' || p.trim() === '' || p.trim().length > TEMPLATE_MAX_NAME) {
      fail('INVALID_ARGUMENTS', `${where}: position must be text of 1 to ${TEMPLATE_MAX_NAME} characters.`);
    }
    out.position = p.trim();
  }
  if (has('notes')) {
    const n = raw.notes;
    if (n !== null && (typeof n !== 'string' || n.length > MAX_TEXT)) fail('INVALID_ARGUMENTS', `${where}: notes must be text of ${MAX_TEXT} characters or fewer, or null.`);
    out.notes = n === null || (n as string).trim() === '' ? null : (n as string);
  }
  return out;
}

function readIndexes(value: unknown, field: string, count: number): number[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail('INVALID_ARGUMENTS', `${field} must be an array.`);
  return value.map((v) => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v >= count) {
      fail('INVALID_ARGUMENTS', `${field}: index ${String(v)} is not an entry index (0 to ${count - 1}).`);
    }
    return v;
  });
}

interface TemplateEdit {
  name: string | null;
  add: EntryPatch[];
  update: { index: number; patch: EntryPatch }[];
  remove: number[];
}

function readEdit(args: Record<string, unknown>, count: number): TemplateEdit {
  let name: string | null = null;
  if (args.name !== undefined) {
    if (typeof args.name !== 'string' || args.name.trim() === '' || args.name.trim().length > TEMPLATE_MAX_NAME) {
      fail('INVALID_ARGUMENTS', `name must be text of 1 to ${TEMPLATE_MAX_NAME} characters.`);
    }
    name = args.name.trim();
  }
  for (const key of ['add', 'update'] as const) {
    if (args[key] !== undefined && !Array.isArray(args[key])) fail('INVALID_ARGUMENTS', `${key} must be an array.`);
  }
  const add = ((args.add as unknown[]) ?? []).map((raw, i) => parseEntry(raw, `add[${i}]`, true));
  const updateRaw = (args.update as unknown[]) ?? [];
  const updateIndexes = readIndexes(updateRaw.map((u) => (isPlainObject(u) ? u.index : undefined)), 'update', count);
  const update = updateRaw.map((raw, i) => {
    const { index: _index, ...rest } = raw as Record<string, unknown>;
    const patch = parseEntry(rest, `update[${i}]`, false);
    if (Object.keys(patch).length === 0) fail('INVALID_ARGUMENTS', `update[${i}]: give at least one field to change.`);
    return { index: updateIndexes[i], patch };
  });
  const remove = [...new Set(readIndexes(args.remove, 'remove', count))].sort((a, b) => a - b);
  if (new Set(updateIndexes).size !== updateIndexes.length) fail('INVALID_ARGUMENTS', 'update names one index two times.');
  if (updateIndexes.some((i) => remove.includes(i))) fail('INVALID_ARGUMENTS', 'An index is in update and in remove.');
  if (name === null && add.length === 0 && update.length === 0 && remove.length === 0) {
    fail('INVALID_ARGUMENTS', 'Give a name, add, update, or remove.');
  }
  return { name, add, update, remove };
}

/** The new entry list. Removed entries go out; added entries go to the end. */
function applyEdit(current: TemplateSnapshot[], edit: TemplateEdit, employees: Map<string, EmployeeInfo>): TemplateSnapshot[] {
  const nameOf = (id: string): string => {
    const emp = employees.get(id);
    if (emp?.is_active !== true) fail('EMPLOYEE_NOT_FOUND', `No active employee ${id} in this restaurant.`);
    return emp.name;
  };
  const check = (snap: TemplateSnapshot, where: string): TemplateSnapshot => {
    if (hhmmOf(snap.start_time) === hhmmOf(snap.end_time)) fail('INVALID_ARGUMENTS', `${where}: start and end must differ.`);
    return snap;
  };
  const patches = new Map(edit.update.map((u) => [u.index, u.patch]));
  const kept = current.flatMap((snap, index) => {
    if (edit.remove.includes(index)) return [];
    const patch = patches.get(index);
    if (!patch) return [snap];
    const next = { ...snap, ...patch };
    if (patch.employee_id !== undefined) next.employee_name = nameOf(patch.employee_id);
    return [check(next, `update index ${index}`)];
  });
  const added = edit.add.map((patch, i) =>
    check(
      {
        day_offset: patch.day_offset!,
        start_time: patch.start_time!,
        end_time: patch.end_time!,
        break_duration: patch.break_duration ?? 0,
        position: patch.position!,
        employee_id: patch.employee_id!,
        employee_name: nameOf(patch.employee_id!),
        notes: patch.notes ?? null,
      },
      `add[${i}]`,
    ));
  const next = [...kept, ...added];
  if (next.length === 0) fail('INVALID_ARGUMENTS', 'A week template needs at least one entry. Delete the template in the app.');
  requireEntryLimit(next.length);
  return next;
}

/**
 * Maps the errors of the template RPCs to tool errors. The plain errors
 * (SQLSTATE P0001) go by their message. A SQLSTATE in the shared map of
 * failFromRpc goes through that map, so the lock codes give CONFLICT_RETRY.
 */
function failFromTemplateRpc(error: { code?: string; message?: string }): never {
  const message = error.message ?? '';
  if (hasMappedSqlstate(error)) failFromRpc(error, 'Week template write');
  if (/changed by another user/i.test(message)) fail('STALE_PREVIEW', 'The template changed after the preview. Run the preview again.');
  if (/not authorized/i.test(message)) fail('TOOL_PERMISSION_DENIED', 'You do not have edit:scheduling for this restaurant.');
  if (/not found/i.test(message)) fail('NOT_FOUND', message);
  if (/^(Invalid|Cannot save|Template name)/.test(message)) fail('INVALID_ARGUMENTS', message);
  throw new Error(`Week template write failed: ${message}`);
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

async function listWeekTemplates(ctx: WebToolContext): Promise<ToolResult> {
  const res = await ctx.supabase
    .from('schedule_plan_templates')
    .select('id, name, shift_count, created_at, updated_at')
    .eq('restaurant_id', ctx.restaurantId)
    .order('created_at', { ascending: false });
  const rows = must<{ id: string; name: string; shift_count: number; created_at: string; updated_at: string }[] | null>(res, 'week templates') ?? [];
  return {
    ok: true,
    data: {
      tz: ctx.tz,
      templates: rows.map((r) => ({ id: r.id, name: r.name, entry_count: r.shift_count, created_at: r.created_at, updated_at: r.updated_at })),
    },
  };
}

async function getWeekTemplate(args: Record<string, unknown>, ctx: WebToolContext): Promise<ToolResult> {
  const template = await loadTemplate(ctx.supabase, ctx.restaurantId, requireId(args, 'template_id'));
  const employees = await loadEmployeeMap(ctx.supabase, ctx.restaurantId, template.shifts.map((s) => s.employee_id));
  const entries = template.shifts.map((s, i) => entryView(s, i, employees));
  const byEmployee = byEmployeeView(template.shifts, entries);
  return {
    ok: true,
    data: {
      tz: ctx.tz,
      id: template.id,
      name: template.name,
      updated_at: template.updated_at,
      entries,
      by_employee: byEmployee,
      total_hours: roundHours(byEmployee.reduce((sum, g) => sum + g.hours, 0)),
    },
  };
}

async function updateWeekTemplate(args: Record<string, unknown>, ctx: WebToolContext): Promise<ToolResult> {
  const { supabase, restaurantId } = ctx;
  const templateId = requireId(args, 'template_id');
  const current = await loadTemplate(supabase, restaurantId, templateId);
  // A changed template gives STALE_PREVIEW before the edit is checked against it.
  assertFreshBeforeEdit(args, templateId, current.updated_at);
  const edit = readEdit(args, current.shifts.length);
  const newIds = [...edit.add.map((a) => a.employee_id!), ...edit.update.flatMap((u) => (u.patch.employee_id ? [u.patch.employee_id] : []))];
  const employees = await loadEmployeeMap(supabase, restaurantId, [...current.shifts.map((s) => s.employee_id), ...newIds]);
  const next = applyEdit(current.shifts, edit, employees);
  const name = edit.name ?? current.name;

  return runWriteFlow(ctx, args, ctx.now, {
    tool: 'update_week_template',
    normalizedArgs: { restaurant_id: restaurantId, template_id: templateId, name: edit.name, add: edit.add, update: edit.update, remove: edit.remove },
    tokenIds: [templateId],
    preview: async () => {
      const patched = new Map(edit.update.map((u) => [u.index, u]));
      const keptAfter = current.shifts.flatMap((s, i) => (edit.remove.includes(i) ? [] : [i]));
      const updated = [...patched.keys()].sort((a, b) => a - b).map((index) => ({
        index,
        before: entryView(current.shifts[index], index, employees),
        after: entryView(next[keptAfter.indexOf(index)], index, employees),
      }));
      const firstNew = next.length - edit.add.length;
      return {
        rows: [{ id: templateId, updated_at: current.updated_at }],
        data: {
          tz: ctx.tz,
          template_id: templateId,
          name: { before: current.name, after: name },
          entry_count: { before: current.shifts.length, after: next.length },
          changes: {
            added: next.slice(firstNew).map((s, i) => entryView(s, firstNew + i, employees)),
            updated,
            removed: edit.remove.map((i) => entryView(current.shifts[i], i, employees)),
          },
          note: 'The entry indexes change after this write. Read the template again before the next change.',
        },
      };
    },
    confirm: async (rows) => {
      assertFresh(rows, new Map([[templateId, current.updated_at]]));
      const res = await supabase.rpc('update_schedule_plan_template', {
        p_restaurant_id: restaurantId,
        p_template_id: templateId,
        p_name: name,
        p_shifts: next,
        p_expected_updated_at: stampOf(rows, templateId),
      });
      if (res.error) failFromTemplateRpc(res.error);
      return { tz: ctx.tz, template_id: templateId, name, entry_count: next.length, updated_at: res.data?.updated_at ?? null };
    },
  });
}


function readMode(value: unknown): PlanMode {
  if (value === undefined || value === 'replace') return 'replace';
  // merge is the old name of fill_gaps.
  if (value === 'fill_gaps' || value === 'merge') return 'fill_gaps';
  fail('INVALID_ARGUMENTS', 'mode must be replace or fill_gaps.');
}

function readTimeOff(value: unknown): 'skip' | 'trade' {
  if (value === undefined) return 'skip';
  if (value !== 'skip' && value !== 'trade') fail('INVALID_ARGUMENTS', 'time_off must be skip or trade.');
  return value;
}

/** Reads the week state and plans the apply. A load error gives the tool error of its code. */
async function planTemplateWeek(
  ctx: WebToolContext,
  templateId: string,
  monday: string,
  mode: PlanMode,
  timeOff: 'skip' | 'trade',
): Promise<WeekPlan> {
  try {
    const input = await loadWeekPlanInput(ctx.supabase, ctx.restaurantId, templateId, monday, ctx.tz);
    return planWeek({ ...input, mode, timeOff });
  } catch (error) {
    if (error instanceof WeekPlanLoadError && error.code === 'NOT_FOUND') fail('NOT_FOUND', `No week template ${templateId} in this restaurant.`);
    throw error;
  }
}

/** The hash of what the confirm sends. A different plan at the confirm gives STALE_PREVIEW. */
const planHash = (plan: WeekPlan): Promise<string> => canonicalArgsHash({ operations: plan.operations, expected: plan.expected });

const isEmptyPlan = (plan: WeekPlan): boolean =>
  plan.operations.delete.length === 0 && plan.operations.change.length === 0 && plan.operations.insert.length === 0;

const NOTIFY_NOTE =
  'The new shifts are drafts. A changed published shift stays published, so the employee sees the new time now. ' +
  'publish_week sends the messages of the notify list.';

async function applyWeekTemplate(args: Record<string, unknown>, ctx: WebToolContext): Promise<ToolResult> {
  const { supabase, restaurantId, tz } = ctx;
  const templateId = requireId(args, 'template_id');
  const monday = weekStartDateStr(requireDay(args, 'week_start'));
  const mode = readMode(args.mode);
  const timeOff = readTimeOff(args.time_off);
  const sunday = addDaysToDateStr(monday, DAYS_PER_WEEK - 1);
  if (sunday < toBusinessDay(ctx.now, tz)) fail('INVALID_ARGUMENTS', `The week of ${monday} is in the past.`);

  const template = await loadTemplate(supabase, restaurantId, templateId);
  requireEntryLimit(template.shifts.length);
  if (!template.shifts.some(isValidDayOffset)) fail('INVALID_ARGUMENTS', 'The template has no valid entries.');
  const week = { start: monday, end: sunday };
  const head = { tz, template_id: templateId, week, mode, time_off: timeOff };

  return runWriteFlow(ctx, args, ctx.now, {
    tool: 'apply_week_template',
    normalizedArgs: { restaurant_id: restaurantId, template_id: templateId, monday, mode, time_off: timeOff, tz },
    tokenIds: [templateId],
    preview: async () => {
      const plan = await planTemplateWeek(ctx, templateId, monday, mode, timeOff);
      return {
        rows: [{ id: templateId, updated_at: template.updated_at, shifts_hash: await planHash(plan) }],
        data: {
          ...head,
          template_name: template.name,
          counts: { add: plan.add.length, change: plan.change.length, delete: plan.delete.length, skip: plan.skip.length },
          add: plan.add,
          change: plan.change,
          delete: plan.delete,
          skip: plan.skip,
          flags: plan.flags,
          notify: plan.notify,
          holiday_hours: plan.holiday_hours,
          last_apply: plan.last_apply,
          note: NOTIFY_NOTE,
        },
      };
    },
    confirm: async (rows) => {
      const templateNow = await loadTemplate(supabase, restaurantId, templateId);
      assertFresh(rows, new Map([[templateId, templateNow.updated_at]]));
      const plan = await planTemplateWeek(ctx, templateId, monday, mode, timeOff);
      if (rows[0].shifts_hash !== (await planHash(plan))) {
        fail('STALE_PREVIEW', 'The schedule changed after the preview. Run the preview again.');
      }
      if (isEmptyPlan(plan)) {
        return { ...head, changed: false, message: 'This week already matches the template. Nothing changed.' };
      }
      // The executor locks the restaurant and checks `expected` again, so a
      // change after this read gives PT409, and failFromRpc maps it to
      // STALE_PREVIEW.
      const res = await supabase.rpc('apply_week_template_plan', {
        p_restaurant_id: restaurantId,
        p_template_id: templateId,
        p_week_start: monday,
        p_mode: mode,
        p_operations: plan.operations,
        p_expected: plan.expected,
      });
      if (res.error) failFromRpc(res.error, 'apply_week_template_plan');
      return { ...head, ...((res.data ?? {}) as Record<string, unknown>), notify: plan.notify, note: NOTIFY_NOTE };
    },
  });
}

/** The entry of the 4 week template tools. The dispatcher checks the gate first. */
export function runWeekTemplateTool(name: string, args: Record<string, unknown>, ctx: WebToolContext): Promise<ToolResult> {
  return runHandler(async () => {
    switch (name) {
      case 'list_week_templates':
        return listWeekTemplates(ctx);
      case 'get_week_template':
        return getWeekTemplate(args, ctx);
      case 'update_week_template':
        return updateWeekTemplate(args, ctx);
      case 'apply_week_template':
        return applyWeekTemplate(args, ctx);
      default:
        return fail('INVALID_ARGUMENTS', `${name} is not a week template tool.`);
    }
  });
}
