/**
 * The MCP week template tools: list_week_templates, get_week_template,
 * update_week_template, and apply_week_template.
 * Design: docs/superpowers/specs/2026-12-06-mcp-web-only-tools-design.md D4.
 *
 * A week template is a row of `schedule_plan_templates`. Its `shifts` JSONB
 * holds restaurant-local wall clocks with a Monday-anchored `day_offset`.
 * The writes call the RPCs of the Week Templates tab:
 * `update_schedule_plan_template` (one compare-and-set UPDATE). The apply
 * calls `mcp_apply_week_template`, which applies the template under a lock
 * for the restaurant week and checks the preview state again. The time
 * helpers port `src/lib/schedulePlanTemplates.ts` to the edge code.
 */

import { addDaysToDateStr, firstInstantOfDay, parseWallClock, toBusinessDay, weekStartDateStr } from './labor/restaurantClock.ts';
import { fetchAllKeyset, fromTable } from './labor/loaderQuery.ts';
import { canonicalArgsHash } from './mcpShiftTemplateTools.ts';
import {
  diffConflicts,
  hourLimitConflict,
  showTime,
  warningsToConflicts,
  weeklyHours,
  type HourShift,
} from './mcpScheduleWritePreview.ts';
import { loadEmployees, rpcConflicts, type EmployeeInfo } from './mcpScheduleWriteTools.ts';
import { findShiftWarnings } from './shiftWarnings.ts';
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
const SHIFT_COLUMNS = 'id, employee_id, start_time, end_time, break_duration, status, locked, position, updated_at';
const DAY_MS = 86_400_000;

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

function parseStoredTime(time: string): { hhmm: string; seconds: number; sortKey: string } {
  const match = STORED_TIME_RE.exec(time);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59 || Number(match[3] ?? 0) > 59) {
    fail('INVALID_ARGUMENTS', 'This template has an invalid shift time.');
  }
  const [, hh, mm, ss = '00'] = match;
  return { hhmm: `${hh}:${mm}`, seconds: Number(ss), sortKey: `${hh}:${mm}:${ss}` };
}

/** The HH:MM:SS key of a stored time, or the raw text when it is not valid. A read must not fail on it. */
function clockKey(time: string): string {
  const match = STORED_TIME_RE.exec(time);
  return match ? `${match[1]}:${match[2]}:${match[3] ?? '00'}` : time;
}

function isValidDayOffset(snap: TemplateSnapshot): boolean {
  return Number.isInteger(snap.day_offset) && snap.day_offset >= 0 && snap.day_offset < DAYS_PER_WEEK;
}

function toInstant(day: string, time: { hhmm: string; seconds: number }, tz: string): Date {
  return new Date(Date.parse(parseWallClock(`${day}T${time.hhmm}`, tz)) + time.seconds * 1000);
}

/**
 * The shifts of a template in the week that starts on `monday`, in `tz`. An
 * entry with a bad `day_offset` is skipped. An end at or before the start ends
 * on the next day. The same rules as `buildShiftsFromTemplate` in the web app.
 */
export function buildShiftsFromTemplate(snapshots: TemplateSnapshot[], monday: string, tz: string): TemplateShiftInsert[] {
  const out: TemplateShiftInsert[] = [];
  snapshots.forEach((snap, index) => {
    if (!isValidDayOffset(snap)) return;
    const day = addDaysToDateStr(monday, snap.day_offset);
    const start = parseStoredTime(snap.start_time);
    const end = parseStoredTime(snap.end_time);
    const endDay = end.sortKey <= start.sortKey ? addDaysToDateStr(day, 1) : day;
    const newStart = toInstant(day, start, tz);
    const newEnd = toInstant(endDay, end, tz);
    if (newEnd <= newStart) fail('INVALID_ARGUMENTS', `A template shift has no length on ${day} after the DST change.`);
    out.push({
      index,
      employee_id: snap.employee_id,
      start_time: newStart.toISOString(),
      end_time: newEnd.toISOString(),
      break_duration: snap.break_duration,
      position: snap.position,
      notes: snap.notes ?? null,
    });
  });
  return out;
}

/** The restaurant week of `monday`: the first instant of Monday to the last ms before the next Monday. */
export function templateWeekBounds(monday: string, tz: string): { start: string; end: string } {
  return {
    start: firstInstantOfDay(monday, tz).toISOString(),
    end: new Date(firstInstantOfDay(addDaysToDateStr(monday, DAYS_PER_WEEK), tz).getTime() - 1).toISOString(),
  };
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
 * INVALID_ARGUMENTS. The preview makes conflict RPC calls for each entry, so
 * the limit keeps the preview in the time limit of the connector.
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
  return {
    ok: true,
    data: {
      tz: ctx.tz,
      id: template.id,
      name: template.name,
      updated_at: template.updated_at,
      entries: template.shifts.map((s, i) => entryView(s, i, employees)),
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

type ShiftRow = HourShift & { id: string; locked: boolean; position: string | null; updated_at: string };

/** The shifts that start from one day before the week to one day after it. */
/**
 * The shifts whose time range overlaps the week, with 1 day more on each
 * side. A shift that starts before the range and ends in it (a shift of more
 * than one day) is in the read, so the merge plan sees each overlap that the
 * SQL INSERT sees. mcp_apply_week_template reads the same set.
 */
async function loadWeekShifts(supabase: Client, restaurantId: string, bounds: { start: string; end: string }): Promise<ShiftRow[]> {
  const from = new Date(Date.parse(bounds.start) - DAY_MS).toISOString();
  const to = new Date(Date.parse(bounds.end) + DAY_MS).toISOString();
  const page = await fetchAllKeyset<ShiftRow, 'start_time'>(
    () => fromTable(supabase, 'shifts').select(SHIFT_COLUMNS).eq('restaurant_id', restaurantId).lte('start_time', to).gte('end_time', from),
    'start_time',
  );
  if (page.capped) throw new Error('Too many shifts near the week. The read is not complete.');
  return page.rows;
}

/** A hash of the shifts the apply reads, so a change after the preview gives STALE_PREVIEW. */
function weekHash(shifts: ShiftRow[]): Promise<string> {
  const keys = shifts
    .map((s) => [s.id, s.updated_at, s.employee_id, s.start_time, s.end_time, s.status, s.locked])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return canonicalArgsHash(keys);
}

const overlaps = (a: { start_time: string; end_time: string }, b: { start_time: string; end_time: string }) =>
  Date.parse(a.start_time) < Date.parse(b.end_time) && Date.parse(a.end_time) > Date.parse(b.start_time);

interface ApplyPlan {
  create: TemplateShiftInsert[];
  skipped: { index: number; employee_id: string; reason: 'employee_inactive' | 'overlaps_existing_shift' }[];
  deleted: ShiftRow[];
  keptLocked: ShiftRow[];
}

/** The plan of `apply_schedule_plan_template`: the same skip and delete rules as the SQL function. */
function planApply(
  built: TemplateShiftInsert[],
  shifts: ShiftRow[],
  employees: Map<string, EmployeeInfo>,
  bounds: { start: string; end: string },
  mode: 'replace' | 'merge',
): ApplyPlan {
  const inWeek = (s: ShiftRow) => Date.parse(s.start_time) >= Date.parse(bounds.start) && Date.parse(s.start_time) <= Date.parse(bounds.end);
  const plan: ApplyPlan = { create: [], skipped: [], deleted: [], keptLocked: [] };
  if (mode === 'replace') {
    plan.deleted = shifts.filter((s) => inWeek(s) && !s.locked);
    plan.keptLocked = shifts.filter((s) => inWeek(s) && s.locked);
  }
  for (const b of built) {
    if (employees.get(b.employee_id)?.is_active !== true) {
      plan.skipped.push({ index: b.index, employee_id: b.employee_id, reason: 'employee_inactive' });
    } else if (mode === 'merge' && shifts.some((s) => s.employee_id === b.employee_id && overlaps(s, b))) {
      // The SQL merge check reads every shift of the employee, also a cancelled one.
      plan.skipped.push({ index: b.index, employee_id: b.employee_id, reason: 'overlaps_existing_shift' });
    } else {
      plan.create.push(b);
    }
  }
  return plan;
}

function readMode(value: unknown): 'replace' | 'merge' {
  if (value === undefined) return 'replace';
  if (value !== 'replace' && value !== 'merge') fail('INVALID_ARGUMENTS', 'mode must be replace or merge.');
  return value;
}

async function applyWeekTemplate(args: Record<string, unknown>, ctx: WebToolContext): Promise<ToolResult> {
  const { supabase, restaurantId, tz } = ctx;
  const templateId = requireId(args, 'template_id');
  const monday = weekStartDateStr(requireDay(args, 'week_start'));
  const mode = readMode(args.mode);
  const sunday = addDaysToDateStr(monday, DAYS_PER_WEEK - 1);
  if (sunday < toBusinessDay(ctx.now, tz)) fail('INVALID_ARGUMENTS', `The week of ${monday} is in the past.`);

  const template = await loadTemplate(supabase, restaurantId, templateId);
  requireEntryLimit(template.shifts.length);
  const built = buildShiftsFromTemplate(template.shifts, monday, tz);
  if (built.length === 0) fail('INVALID_ARGUMENTS', 'The template has no valid entries.');
  const bounds = templateWeekBounds(monday, tz);
  const [shifts, employees] = await Promise.all([
    loadWeekShifts(supabase, restaurantId, bounds),
    loadEmployeeMap(supabase, restaurantId, built.map((b) => b.employee_id)),
  ]);
  const hash = await weekHash(shifts);
  // The entries of the active employees. An employee who is inactive at the
  // preview is skipped. A change of this set after the preview gives
  // STALE_PREVIEW, and the RPC refuses an employee who is inactive at the
  // write, before it deletes a shift.
  const activeBuilt = built.filter((b) => employees.get(b.employee_id)?.is_active === true);
  const activeHash = await canonicalArgsHash([...new Set(activeBuilt.map((b) => b.employee_id))].sort());
  const week = { start: monday, end: sunday };

  return runWriteFlow(ctx, args, ctx.now, {
    tool: 'apply_week_template',
    normalizedArgs: { restaurant_id: restaurantId, template_id: templateId, monday, mode, tz },
    tokenIds: [templateId],
    preview: async () => {
      const plan = planApply(built, shifts, employees, bounds, mode);
      const deletedIds = new Set(plan.deleted.map((s) => s.id));
      const newRows = plan.create.map((c) => ({ ...c, id: `new-${c.index}`, status: 'scheduled' }));
      const setBefore = shifts.filter((s) => !deletedIds.has(s.id));
      const setAfter: (HourShift & { id: string })[] = [...setBefore, ...newRows];
      const newIds = new Set(newRows.map((r) => r.id));
      const warnings = findShiftWarnings(setAfter).filter((w) => newIds.has(w.shift_id) || newIds.has(w.other_shift_id));
      const conflicts = warningsToConflicts(warnings, setAfter);
      for (const employeeId of new Set(newRows.map((r) => r.employee_id))) {
        const emp = employees.get(employeeId);
        const c = hourLimitConflict({
          employeeId,
          hours: weeklyHours(setAfter, employeeId, monday, tz),
          dob: emp?.date_of_birth ?? null,
          weekStart: monday,
          viewSaysMinor: emp?.is_minor === true,
        });
        if (c) conflicts.push(c);
      }
      const rpcFor = await rpcConflicts(supabase, restaurantId, newRows);
      for (const r of newRows) conflicts.push(...rpcFor(r, r.id));
      const nameOf = (id: string) => employees.get(id)?.name ?? null;
      const shiftView = (s: ShiftRow) => ({
        shift_id: s.id,
        employee_id: s.employee_id,
        start: showTime(s.start_time, tz),
        end: showTime(s.end_time, tz),
        position: s.position,
        status: s.status,
      });
      return {
        rows: [{ id: templateId, updated_at: template.updated_at, shifts_hash: hash, active_hash: activeHash }],
        data: {
          tz,
          template_id: templateId,
          template_name: template.name,
          week,
          mode,
          counts: { create: plan.create.length, delete: plan.deleted.length, skip: plan.skipped.length },
          create: plan.create.map((c) => ({
            index: c.index,
            shift_id: `new-${c.index}`,
            employee_id: c.employee_id,
            employee_name: nameOf(c.employee_id),
            position: c.position,
            start: showTime(c.start_time, tz),
            end: showTime(c.end_time, tz),
            break_minutes: c.break_duration,
          })),
          skipped: plan.skipped.map((s) => ({ ...s, employee_name: nameOf(s.employee_id) })),
          delete: plan.deleted.map(shiftView),
          kept_locked: plan.keptLocked.map(shiftView),
          // Every conflict is about a new shift, so each one is new.
          conflicts: diffConflicts([], conflicts),
          note: 'The new shifts are drafts. publish_week publishes them.',
        },
      };
    },
    confirm: async (rows) => {
      const [again, templateNow] = await Promise.all([
        loadWeekShifts(supabase, restaurantId, bounds),
        loadTemplate(supabase, restaurantId, templateId),
      ]);
      assertFresh(rows, new Map([[templateId, templateNow.updated_at]]));
      if (rows[0].shifts_hash !== (await weekHash(again))) fail('STALE_PREVIEW', 'The shifts of the week changed after the preview. Run the preview again.');
      if (rows[0].active_hash !== activeHash) {
        fail('STALE_PREVIEW', 'An employee of the template became active or inactive after the preview. Run the preview again.');
      }
      // The RPC locks the restaurant and checks this state again, so a
      // shift that the preview did not show is not deleted, and a second
      // confirm of the same preview gives PT409.
      const res = await supabase.rpc('mcp_apply_week_template', {
        p_restaurant_id: restaurantId,
        p_template_id: templateId,
        p_expected_template_updated_at: stampOf(rows, templateId),
        p_target_start: bounds.start,
        p_target_end: bounds.end,
        p_shifts: activeBuilt.map(({ index: _index, ...shift }) => shift),
        p_merge_mode: mode,
        p_expected_shifts: [...again]
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((s) => ({ id: s.id, updated_at: s.updated_at })),
      });
      if (res.error) failFromTemplateRpc(res.error);
      // The RPC counts only the skips of the entries it got. The entries of
      // inactive employees stay out of the payload, so add them here, as the
      // preview counts them.
      const data = (res.data ?? {}) as Record<string, unknown>;
      const inactiveSkips = built.length - activeBuilt.length;
      // A merge can write no row: each entry overlaps a shift, or each
      // employee of the template is inactive. Then no stamp changes and a
      // second confirm of the token passes again. Say that nothing changed,
      // so the result does not report a change two times. skipped_count
      // gives the reasons.
      const nothingWritten = data.inserted_count === 0 && data.deleted_count === 0;
      return {
        ...(nothingWritten ? { changed: false, message: 'No shift was added or deleted. Nothing changed. skipped_count gives the skipped entries.' } : {}),
        tz,
        template_id: templateId,
        week,
        mode,
        ...data,
        skipped_count: (typeof data.skipped_count === 'number' ? data.skipped_count : 0) + inactiveSkips,
      };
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
