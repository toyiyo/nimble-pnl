/**
 * The MCP time punch tools: create_time_punch, update_time_punch, and
 * delete_time_punch.
 * Design: docs/superpowers/specs/2026-12-06-mcp-web-only-tools-design.md D8.
 *
 * Each write needs a reason. The SQL functions `mcp_create_time_punch`,
 * `mcp_update_time_punch`, and `mcp_delete_time_punch` write the punch and a
 * `time_punch_audit_log` row in one transaction, and check the role and the
 * `updated_at` again. A time in the args is a restaurant wall clock.
 */

import { parseWallClock } from './labor/restaurantClock.ts';
import { showTime } from './mcpScheduleWritePreview.ts';
import {
  fail,
  failFromRpc,
  isRealDay,
  MAX_TEXT,
  must,
  requireId,
  requireReason,
  rowStamp,
  runHandler,
  runWriteFlow,
  stampOf,
  type ToolResult,
  type WebToolContext,
} from './mcpWriteFlow.ts';
import { PUNCH_LIST_MAX, PUNCH_TYPES } from './mcpWebToolLimits.ts';

const PUNCH_COLUMNS = 'id, employee_id, punch_type, punch_time, notes, shift_id, created_at, updated_at';
const WALL_CLOCK_RE = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d$/;
/** The window around a punch that the preview shows, as in the open shift rule. */
const CONTEXT_HOURS = 16;
const HOUR_MS = 3_600_000;

type Row = Record<string, unknown>;


function readPunchTime(args: Row, tz: string): string {
  const value = args.punch_time;
  const match = typeof value === 'string' ? WALL_CLOCK_RE.exec(value) : null;
  if (!match || !isRealDay(match[1])) {
    fail('INVALID_ARGUMENTS', 'punch_time must be a restaurant local time "YYYY-MM-DDTHH:MM".');
  }
  return parseWallClock(value as string, tz);
}

function readPunchType(args: Row): string {
  if (typeof args.punch_type !== 'string' || !(PUNCH_TYPES as readonly string[]).includes(args.punch_type)) {
    fail('INVALID_ARGUMENTS', `punch_type must be one of: ${PUNCH_TYPES.join(', ')}.`);
  }
  return args.punch_type;
}

function readNotes(args: Row): string | null {
  if (args.notes === null || args.notes === undefined) return null;
  if (typeof args.notes !== 'string' || args.notes.length > MAX_TEXT) {
    fail('INVALID_ARGUMENTS', `notes must be a string of ${MAX_TEXT} characters or fewer.`);
  }
  return args.notes.trim() || null;
}

function punchView(row: Row, tz: string): Row {
  return {
    id: row.id,
    punch_type: row.punch_type,
    punch_time: showTime(String(row.punch_time), tz),
    notes: row.notes ?? null,
  };
}

async function loadEmployee(ctx: WebToolContext, id: string): Promise<Row> {
  const row = must<Row | null>(
    await ctx.supabase
      .from('employees')
      .select('id, name, status')
      .eq('restaurant_id', ctx.restaurantId)
      .eq('id', id)
      .maybeSingle(),
    'the employee',
  );
  if (!row) fail('NOT_FOUND', 'No employee with this id in the restaurant.');
  return row;
}

async function loadPunch(ctx: WebToolContext, id: string): Promise<Row> {
  const row = must<Row | null>(
    await ctx.supabase
      .from('time_punches')
      .select(PUNCH_COLUMNS)
      .eq('restaurant_id', ctx.restaurantId)
      .eq('id', id)
      .maybeSingle(),
    'the time punch',
  );
  if (!row) fail('NOT_FOUND', 'No time punch with this id in the restaurant.');
  return row;
}

/** The punches of the employee within 16 h of `at`, oldest first. */
async function nearbyPunches(ctx: WebToolContext, employeeId: string, at: string): Promise<Row[]> {
  const ms = Date.parse(at);
  return (
    must<Row[]>(
      await ctx.supabase
        .from('time_punches')
        .select(PUNCH_COLUMNS)
        .eq('restaurant_id', ctx.restaurantId)
        .eq('employee_id', employeeId)
        .gte('punch_time', new Date(ms - CONTEXT_HOURS * HOUR_MS).toISOString())
        .lte('punch_time', new Date(ms + CONTEXT_HOURS * HOUR_MS).toISOString())
        .order('punch_time', { ascending: true })
        .limit(PUNCH_LIST_MAX),
      'the nearby punches',
    ) ?? []
  );
}

/**
 * Warnings for the punch sequence after the change: two punches of the same
 * type in a row, and a punch after now. The web app shows these as broken
 * shifts. The write still runs.
 */
function sequenceWarnings(punches: Row[], changedId: string, now: Date): Row[] {
  const sorted = [...punches].sort((a, b) => Date.parse(String(a.punch_time)) - Date.parse(String(b.punch_time)));
  const index = sorted.findIndex((p) => p.id === changedId);
  const warnings: Row[] = [];
  if (index < 0) return warnings;
  const self = sorted[index];
  for (const other of [sorted[index - 1], sorted[index + 1]]) {
    if (other && other.punch_type === self.punch_type) {
      warnings.push({
        type: 'same_type_in_a_row',
        message: `Two ${String(self.punch_type)} punches follow each other.`,
        other_punch_id: other.id,
      });
    }
  }
  if (Date.parse(String(self.punch_time)) > now.getTime()) {
    warnings.push({ type: 'future_time', message: 'The punch time is after now.' });
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// create_time_punch
// ---------------------------------------------------------------------------

async function createTimePunch(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const employeeId = requireId(args, 'employee_id');
  const punchType = readPunchType(args);
  const punchTime = readPunchTime(args, ctx.tz);
  const notes = readNotes(args);
  const reason = requireReason(args);

  return runWriteFlow(ctx.supabase, args, ctx.now, {
    tool: 'create_time_punch',
    normalizedArgs: { employee_id: employeeId, punch_type: punchType, punch_time: punchTime, notes, reason },
    // The new id is in the token, so a replay of the confirm gives 'duplicate'.
    tokenIds: null,
    preview: async () => {
      const employee = await loadEmployee(ctx, employeeId);
      const newId = crypto.randomUUID();
      const nearby = await nearbyPunches(ctx, employeeId, punchTime);
      const punch = { id: newId, punch_type: punchType, punch_time: punchTime };
      const warnings = sequenceWarnings([...nearby, punch], newId, ctx.now);
      if (employee.status !== 'active') warnings.push({ type: 'inactive_employee', message: 'The employee is not active.' });
      return {
        rows: [{ id: newId, updated_at: 'new' }],
        data: {
          tz: ctx.tz,
          employee: { id: employee.id, name: employee.name },
          new_punch: { punch_type: punchType, punch_time: showTime(punchTime, ctx.tz), notes },
          reason,
          nearby_punches: nearby.map((row) => punchView(row, ctx.tz)),
          warnings,
        },
      };
    },
    confirm: async (rows) => {
      if (rows.length !== 1) fail('PREVIEW_MISMATCH', 'The preview_token does not hold a new punch. Run the preview again.');
      const res = await ctx.supabase.rpc('mcp_create_time_punch', {
        p_restaurant_id: ctx.restaurantId,
        p_punch_id: rows[0].id,
        p_employee_id: employeeId,
        p_punch_type: punchType,
        p_punch_time: punchTime,
        p_notes: notes,
        p_reason: reason,
      });
      if (res.error) failFromRpc(res.error, 'mcp_create_time_punch');
      const data = (res.data ?? {}) as Row;
      const result = { tz: ctx.tz, status: data.status, punch_id: rows[0].id, punch_time: showTime(punchTime, ctx.tz) };
      // A replay of the confirm adds nothing: the punch exists ('duplicate'),
      // or a manager deleted it after the create ('deleted').
      if (data.status === 'duplicate') {
        return { ...result, changed: false, message: 'This preview_token already added the punch. Nothing changed.' };
      }
      if (data.status === 'deleted') {
        return {
          ...result,
          changed: false,
          message: 'The punch of this preview_token was deleted after the create. Nothing changed. Run a new preview to add it again.',
        };
      }
      return result;
    },
  });
}

// ---------------------------------------------------------------------------
// update_time_punch
// ---------------------------------------------------------------------------

async function updateTimePunch(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const punchId = requireId(args, 'punch_id');
  const reason = requireReason(args);
  const fields: Row = {};
  if ('punch_type' in args) fields.punch_type = readPunchType(args);
  if ('punch_time' in args) fields.punch_time = readPunchTime(args, ctx.tz);
  if ('notes' in args) fields.notes = readNotes(args);
  if (Object.keys(fields).length === 0) fail('INVALID_ARGUMENTS', 'Give punch_type, punch_time, or notes to change.');

  return runWriteFlow(ctx.supabase, args, ctx.now, {
    tool: 'update_time_punch',
    normalizedArgs: { punch_id: punchId, fields, reason },
    tokenIds: [punchId],
    preview: async () => {
      const current = await loadPunch(ctx, punchId);
      const changes = Object.entries(fields).filter(([key, value]) =>
        key === 'punch_time' ? Date.parse(String(current.punch_time)) !== Date.parse(String(value)) : (current[key] ?? null) !== value,
      );
      if (changes.length === 0) fail('INVALID_ARGUMENTS', 'Nothing changes: each field already has this value.');
      const after = { ...current, ...fields };
      const nearby = await nearbyPunches(ctx, String(current.employee_id), String(after.punch_time));
      const merged = [...nearby.filter((p) => p.id !== punchId), after];
      return {
        rows: [{ id: punchId, updated_at: rowStamp(current) }],
        data: {
          tz: ctx.tz,
          employee_id: current.employee_id,
          before: punchView(current, ctx.tz),
          after: punchView(after, ctx.tz),
          reason,
          nearby_punches: nearby.filter((p) => p.id !== punchId).map((row) => punchView(row, ctx.tz)),
          warnings: sequenceWarnings(merged, punchId, ctx.now),
        },
      };
    },
    confirm: async (rows) => {
      const res = await ctx.supabase.rpc('mcp_update_time_punch', {
        p_restaurant_id: ctx.restaurantId,
        p_punch_id: punchId,
        p_expected_updated_at: stampOf(rows, punchId),
        p_changes: fields,
        p_reason: reason,
      });
      if (res.error) failFromRpc(res.error, 'mcp_update_time_punch');
      return { tz: ctx.tz, status: 'updated', punch_id: punchId };
    },
  });
}

// ---------------------------------------------------------------------------
// delete_time_punch
// ---------------------------------------------------------------------------

async function deleteTimePunch(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const punchId = requireId(args, 'punch_id');
  const reason = requireReason(args);
  return runWriteFlow(ctx.supabase, args, ctx.now, {
    tool: 'delete_time_punch',
    normalizedArgs: { punch_id: punchId, reason },
    tokenIds: [punchId],
    preview: async () => {
      const current = await loadPunch(ctx, punchId);
      return {
        rows: [{ id: punchId, updated_at: rowStamp(current) }],
        data: { tz: ctx.tz, employee_id: current.employee_id, punch: punchView(current, ctx.tz), reason },
      };
    },
    confirm: async (rows) => {
      const res = await ctx.supabase.rpc('mcp_delete_time_punch', {
        p_restaurant_id: ctx.restaurantId,
        p_punch_id: punchId,
        p_expected_updated_at: stampOf(rows, punchId),
        p_reason: reason,
      });
      if (res.error) failFromRpc(res.error, 'mcp_delete_time_punch');
      return { tz: ctx.tz, status: 'deleted', punch_id: punchId };
    },
  });
}

/** The entry of the 3 punch tools. The dispatcher checks the role gate first. */
export function runTimePunchTool(name: string, args: Row, ctx: WebToolContext): Promise<ToolResult> {
  return runHandler(async () => {
    switch (name) {
      case 'create_time_punch':
        return createTimePunch(args, ctx);
      case 'update_time_punch':
        return updateTimePunch(args, ctx);
      case 'delete_time_punch':
        return deleteTimePunch(args, ctx);
      default:
        return fail('INVALID_ARGUMENTS', `${name} is not a time punch tool.`);
    }
  });
}
