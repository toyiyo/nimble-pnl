/**
 * The MCP employee tools: list_employees, update_employee, and
 * set_employee_status.
 * Design: docs/superpowers/specs/2026-12-06-mcp-web-only-tools-design.md D5, D7.
 *
 * The reads use `employees_secure`. It gives NULL pay without view:pay_rates,
 * so the tools leave out the pay fields for that caller. update_employee
 * writes through `mcp_update_employee` (one transaction with the history row).
 * set_employee_status calls the RPCs of the web UI: `deactivate_employee`
 * and `reactivate_employee`.
 */

import { toBusinessDay } from './labor/restaurantClock.ts';
import { showTime } from './mcpScheduleWritePreview.ts';
import { hasCapability } from './tools-registry.ts';
import {
  assertFresh,
  dollars,
  fail,
  failFromRpc,
  isRealDay,
  must,
  requireId,
  runHandler,
  runWriteFlow,
  stampOf,
  type Client,
  type ToolResult,
  type WebToolContext,
} from './mcpWriteFlow.ts';

const PLAIN_COLUMNS =
  'id, name, position, area, status, is_active, employment_type, compensation_type, hire_date, termination_date, ' +
  'tip_eligible, requires_time_punch, notes, deactivated_at, deactivation_reason, updated_at';
const PAY_COLUMNS = 'hourly_rate, salary_amount, pay_period_type, contractor_payment_amount, contractor_payment_interval';
/** The max number of future shifts that the status preview lists. */
const MAX_LISTED_SHIFTS = 50;

const STATUS_FILTERS = ['active', 'inactive', 'all'] as const;
const EMPLOYMENT_TYPES = ['full_time', 'part_time'];
const PAY_TYPES = ['hourly', 'salary', 'contractor'];
const PAY_PERIODS = ['weekly', 'bi-weekly', 'semi-monthly', 'monthly'];
const CONTRACTOR_INTERVALS = ['weekly', 'bi-weekly', 'monthly', 'per-job'];
/** The pay amounts. The tools take dollars. The table holds cents. */
const AMOUNT_FIELDS = ['hourly_rate', 'salary_amount', 'contractor_payment_amount'] as const;
const PAY_FIELDS = ['compensation_type', ...AMOUNT_FIELDS, 'pay_period_type', 'contractor_payment_interval'];
const TEXT_FIELDS = ['name', 'position', 'area', 'notes'] as const;
const AMOUNT_OF_TYPE: Record<string, (typeof AMOUNT_FIELDS)[number]> = {
  hourly: 'hourly_rate',
  salary: 'salary_amount',
  contractor: 'contractor_payment_amount',
};
const MAX_TEXT = 500;
/** One million dollars, in cents. A higher amount is a typo. */
const MAX_AMOUNT_CENTS = 100_000_000;

type Row = Record<string, unknown>;

async function canSeePay(ctx: WebToolContext): Promise<boolean> {
  return hasCapability(ctx.restaurantId, ctx.supabase, 'view:pay_rates');
}

function employeeView(row: Row, tz: string, pay: boolean): Row {
  const view: Row = {
    id: row.id,
    name: row.name,
    position: row.position,
    area: row.area ?? null,
    status: row.status,
    employment_type: row.employment_type,
    compensation_type: row.compensation_type,
    hire_date: row.hire_date ?? null,
    termination_date: row.termination_date ?? null,
    tip_eligible: row.tip_eligible ?? null,
    requires_time_punch: row.requires_time_punch ?? null,
    notes: row.notes ?? null,
    deactivated_at: typeof row.deactivated_at === 'string' ? showTime(row.deactivated_at, tz).local : null,
    deactivation_reason: row.deactivation_reason ?? null,
    updated_at: row.updated_at,
  };
  if (pay) {
    view.hourly_rate = dollars(row.hourly_rate as number | null);
    view.salary_amount = dollars(row.salary_amount as number | null);
    view.pay_period_type = row.pay_period_type ?? null;
    view.contractor_payment_amount = dollars(row.contractor_payment_amount as number | null);
    view.contractor_payment_interval = row.contractor_payment_interval ?? null;
  }
  return view;
}

async function loadEmployee(ctx: WebToolContext, id: string, pay: boolean): Promise<Row> {
  const columns = pay ? `${PLAIN_COLUMNS}, ${PAY_COLUMNS}` : PLAIN_COLUMNS;
  const row = must<Row | null>(
    await ctx.supabase
      .from('employees_secure')
      .select(columns)
      .eq('restaurant_id', ctx.restaurantId)
      .eq('id', id)
      .maybeSingle(),
    'the employee',
  );
  if (!row) fail('NOT_FOUND', 'No employee with this id in the restaurant.');
  return row;
}

// ---------------------------------------------------------------------------
// list_employees
// ---------------------------------------------------------------------------

async function listEmployees(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const status = args.status ?? 'active';
  if (!STATUS_FILTERS.includes(status as (typeof STATUS_FILTERS)[number])) {
    fail('INVALID_ARGUMENTS', 'status must be active, inactive, or all.');
  }
  const pay = await canSeePay(ctx);
  let query = ctx.supabase
    .from('employees_secure')
    .select(pay ? `${PLAIN_COLUMNS}, ${PAY_COLUMNS}` : PLAIN_COLUMNS)
    .eq('restaurant_id', ctx.restaurantId);
  if (status === 'active') query = query.eq('status', 'active');
  if (status === 'inactive') query = query.in('status', ['inactive', 'terminated']);
  if (typeof args.position === 'string' && args.position.trim()) query = query.eq('position', args.position.trim());
  if (typeof args.area === 'string' && args.area.trim()) query = query.eq('area', args.area.trim());
  const rows = must<Row[]>(await query.order('name', { ascending: true }).limit(1000), 'the employees') ?? [];
  return {
    ok: true,
    data: {
      tz: ctx.tz,
      status,
      count: rows.length,
      pay_hidden: !pay,
      employees: rows.map((row) => employeeView(row, ctx.tz, pay)),
    },
  };
}

// ---------------------------------------------------------------------------
// update_employee
// ---------------------------------------------------------------------------

interface UpdateArgs {
  employeeId: string;
  /** The requested fields, in the units of the table (cents). */
  fields: Row;
  effectiveDate: string;
}

function readText(args: Row, key: string, fields: Row): void {
  if (!(key in args)) return;
  const value = args[key];
  if (value === null && (key === 'notes' || key === 'area')) {
    fields[key] = null;
    return;
  }
  if (typeof value !== 'string' || value.trim() === '') fail('INVALID_ARGUMENTS', `${key} must be a non-empty string.`);
  if (value.trim().length > MAX_TEXT) fail('INVALID_ARGUMENTS', `${key} must be ${MAX_TEXT} characters or fewer.`);
  fields[key] = value.trim();
}

function readEnum(args: Row, key: string, allowed: string[], fields: Row): void {
  if (!(key in args)) return;
  if (typeof args[key] !== 'string' || !allowed.includes(args[key] as string)) {
    fail('INVALID_ARGUMENTS', `${key} must be one of: ${allowed.join(', ')}.`);
  }
  fields[key] = args[key];
}

function readUpdateArgs(args: Row, ctx: WebToolContext): UpdateArgs {
  const employeeId = requireId(args, 'employee_id');
  const fields: Row = {};
  for (const key of TEXT_FIELDS) readText(args, key, fields);
  readEnum(args, 'employment_type', EMPLOYMENT_TYPES, fields);
  readEnum(args, 'compensation_type', PAY_TYPES, fields);
  readEnum(args, 'pay_period_type', PAY_PERIODS, fields);
  readEnum(args, 'contractor_payment_interval', CONTRACTOR_INTERVALS, fields);
  for (const key of ['tip_eligible', 'requires_time_punch']) {
    if (!(key in args)) continue;
    if (typeof args[key] !== 'boolean') fail('INVALID_ARGUMENTS', `${key} must be true or false.`);
    fields[key] = args[key];
  }
  if ('hire_date' in args) {
    if (!isRealDay(args.hire_date)) fail('INVALID_ARGUMENTS', 'hire_date must be a real YYYY-MM-DD date.');
    fields.hire_date = args.hire_date;
  }
  for (const key of AMOUNT_FIELDS) {
    if (!(key in args)) continue;
    const value = args[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      fail('INVALID_ARGUMENTS', `${key} must be a dollar amount more than 0.`);
    }
    const cents = Math.round(value * 100);
    if (cents > MAX_AMOUNT_CENTS) fail('INVALID_ARGUMENTS', `${key} is too large.`);
    fields[key] = cents;
  }
  if ('effective_date' in args && !isRealDay(args.effective_date)) {
    fail('INVALID_ARGUMENTS', 'effective_date must be a real YYYY-MM-DD date.');
  }
  if (Object.keys(fields).length === 0) fail('INVALID_ARGUMENTS', 'Give at least one field to change.');
  const effectiveDate = (args.effective_date as string | undefined) ?? toBusinessDay(ctx.now, ctx.tz);
  return { employeeId, fields, effectiveDate };
}

/** The fields whose value differs from the current row. A type change adds the amount of the new type. */
function changedFields(fields: Row, current: Row): Row {
  const changes: Row = {};
  for (const [key, value] of Object.entries(fields)) {
    if ((current[key] ?? null) !== value) changes[key] = value;
  }
  const payChange = PAY_FIELDS.some((key) => key in changes);
  if (payChange) {
    const type = (changes.compensation_type ?? current.compensation_type) as string;
    const amountKey = AMOUNT_OF_TYPE[type];
    if (!amountKey) fail('INVALID_ARGUMENTS', 'The connector cannot change daily rate pay. Use the web app.');
    if (current.compensation_type === 'daily_rate') {
      fail('INVALID_ARGUMENTS', 'The connector cannot change daily rate pay. Use the web app.');
    }
    if (!(amountKey in changes)) {
      const amount = fields[amountKey] ?? current[amountKey];
      if (typeof amount !== 'number' || amount <= 0) {
        fail('INVALID_ARGUMENTS', `A ${type} employee needs ${amountKey}.`);
      }
      changes[amountKey] = amount;
    }
    if (type === 'salary' && !(changes.pay_period_type ?? current.pay_period_type)) {
      fail('INVALID_ARGUMENTS', 'A salary employee needs pay_period_type.');
    }
  }
  return changes;
}

function shownValue(key: string, value: unknown): unknown {
  return (AMOUNT_FIELDS as readonly string[]).includes(key) ? dollars(value as number | null) : value ?? null;
}

async function updateEmployee(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const input = readUpdateArgs(args, ctx);
  const wantsPay = PAY_FIELDS.some((key) => key in input.fields);
  const pay = await canSeePay(ctx);
  if (wantsPay && !pay) {
    fail('TOOL_PERMISSION_DENIED', 'A pay change needs the view:pay_rates permission.', {
      required_capability: 'view:pay_rates',
    });
  }

  return runWriteFlow(ctx.supabase, args, ctx.now, {
    tool: 'update_employee',
    normalizedArgs: { employee_id: input.employeeId, fields: input.fields, effective_date: input.effectiveDate },
    tokenIds: [input.employeeId],
    preview: async () => {
      const current = await loadEmployee(ctx, input.employeeId, pay);
      const changes = changedFields(input.fields, current);
      if (Object.keys(changes).length === 0) fail('INVALID_ARGUMENTS', 'Nothing changes: each field already has this value.');
      const payChange = PAY_FIELDS.some((key) => key in changes);
      return {
        rows: [{ id: input.employeeId, updated_at: String(current.updated_at) }],
        data: {
          tz: ctx.tz,
          employee: { id: current.id, name: current.name },
          changes: Object.keys(changes).map((key) => ({
            field: key,
            before: shownValue(key, current[key]),
            after: shownValue(key, changes[key]),
          })),
          compensation_history: payChange
            ? { written: true, effective_date: input.effectiveDate }
            : { written: false },
        },
      };
    },
    confirm: async (rows) => {
      const current = await loadEmployee(ctx, input.employeeId, pay);
      assertFresh(rows, new Map([[input.employeeId, current.updated_at as string]]));
      const changes = changedFields(input.fields, current);
      const res = await ctx.supabase.rpc('mcp_update_employee', {
        p_restaurant_id: ctx.restaurantId,
        p_employee_id: input.employeeId,
        p_expected_updated_at: stampOf(rows, input.employeeId),
        p_changes: changes,
        p_effective_date: input.effectiveDate,
      });
      if (res.error) failFromRpc(res.error, 'mcp_update_employee');
      const data = (res.data ?? {}) as Row;
      return {
        tz: ctx.tz,
        employee_id: input.employeeId,
        fields_changed: Object.keys(changes),
        compensation_history_written: data.history_written === true,
        effective_date: data.history_written === true ? input.effectiveDate : null,
      };
    },
  });
}

// ---------------------------------------------------------------------------
// set_employee_status
// ---------------------------------------------------------------------------

interface StatusArgs {
  employeeId: string;
  status: 'active' | 'inactive';
  reason: string | null;
  terminationDate: string;
  removeFutureShifts: boolean;
}

function readStatusArgs(args: Row, ctx: WebToolContext): StatusArgs {
  const employeeId = requireId(args, 'employee_id');
  if (args.status !== 'active' && args.status !== 'inactive') fail('INVALID_ARGUMENTS', 'status must be active or inactive.');
  let reason: string | null = null;
  if (args.reason !== undefined && args.reason !== null) {
    if (typeof args.reason !== 'string' || args.reason.trim().length > MAX_TEXT) {
      fail('INVALID_ARGUMENTS', `reason must be a string of ${MAX_TEXT} characters or fewer.`);
    }
    reason = args.reason.trim() || null;
  }
  if (args.termination_date !== undefined && !isRealDay(args.termination_date)) {
    fail('INVALID_ARGUMENTS', 'termination_date must be a real YYYY-MM-DD date.');
  }
  if (args.remove_from_future_shifts !== undefined && typeof args.remove_from_future_shifts !== 'boolean') {
    fail('INVALID_ARGUMENTS', 'remove_from_future_shifts must be true or false.');
  }
  return {
    employeeId,
    status: args.status,
    reason,
    terminationDate: (args.termination_date as string | undefined) ?? toBusinessDay(ctx.now, ctx.tz),
    removeFutureShifts: args.remove_from_future_shifts !== false,
  };
}

async function futureShifts(ctx: WebToolContext, employeeId: string): Promise<Row[]> {
  return (
    must<Row[]>(
      await ctx.supabase
        .from('shifts')
        .select('id, start_time, end_time, position')
        .eq('restaurant_id', ctx.restaurantId)
        .eq('employee_id', employeeId)
        .eq('status', 'scheduled')
        .gt('start_time', ctx.now.toISOString())
        .order('start_time', { ascending: true })
        .limit(MAX_LISTED_SHIFTS + 1),
      'the future shifts',
    ) ?? []
  );
}

async function currentUser(supabase: Client): Promise<string> {
  const { data } = await supabase.auth.getUser();
  const id = data?.user?.id;
  if (!id) fail('TOOL_PERMISSION_DENIED', 'No signed-in user.');
  return id;
}

async function setEmployeeStatus(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const input = readStatusArgs(args, ctx);
  return runWriteFlow(ctx.supabase, args, ctx.now, {
    tool: 'set_employee_status',
    normalizedArgs: {
      employee_id: input.employeeId,
      status: input.status,
      reason: input.reason,
      termination_date: input.status === 'inactive' ? input.terminationDate : null,
      remove_from_future_shifts: input.removeFutureShifts,
    },
    tokenIds: [input.employeeId],
    preview: async () => {
      const current = await loadEmployee(ctx, input.employeeId, false);
      const active = current.status === 'active';
      if (active === (input.status === 'active')) fail('INVALID_ARGUMENTS', `The employee is already ${current.status}.`);
      const data: Row = {
        tz: ctx.tz,
        employee: { id: current.id, name: current.name, status: current.status },
        new_status: input.status,
      };
      if (input.status === 'inactive') {
        const shifts = input.removeFutureShifts ? await futureShifts(ctx, input.employeeId) : [];
        data.termination_date = input.terminationDate;
        data.reason = input.reason;
        data.shifts_to_cancel = shifts.slice(0, MAX_LISTED_SHIFTS).map((s) => ({
          id: s.id,
          start: showTime(String(s.start_time), ctx.tz),
          end: showTime(String(s.end_time), ctx.tz),
          position: s.position,
        }));
        data.shifts_to_cancel_more = shifts.length > MAX_LISTED_SHIFTS;
      }
      return { rows: [{ id: input.employeeId, updated_at: String(current.updated_at) }], data };
    },
    confirm: async (rows) => {
      const current = await loadEmployee(ctx, input.employeeId, false);
      assertFresh(rows, new Map([[input.employeeId, current.updated_at as string]]));
      const userId = await currentUser(ctx.supabase);
      const res =
        input.status === 'inactive'
          ? await ctx.supabase.rpc('deactivate_employee', {
              p_employee_id: input.employeeId,
              p_deactivated_by: userId,
              p_reason: input.reason,
              p_remove_from_future_shifts: input.removeFutureShifts,
              p_termination_date: input.terminationDate,
            })
          : await ctx.supabase.rpc('reactivate_employee', {
              p_employee_id: input.employeeId,
              p_reactivated_by: userId,
              p_new_hourly_rate: null,
            });
      if (res.error) failFromRpc(res.error, input.status === 'inactive' ? 'deactivate_employee' : 'reactivate_employee');
      return { tz: ctx.tz, employee_id: input.employeeId, status: input.status };
    },
  });
}

/** The entry of the 3 employee tools. The dispatcher checks the role gate first. */
export function runEmployeeTool(name: string, args: Row, ctx: WebToolContext): Promise<ToolResult> {
  return runHandler(async () => {
    switch (name) {
      case 'list_employees':
        return listEmployees(args, ctx);
      case 'update_employee':
        return updateEmployee(args, ctx);
      case 'set_employee_status':
        return setEmployeeStatus(args, ctx);
      default:
        return fail('INVALID_ARGUMENTS', `${name} is not an employee tool.`);
    }
  });
}
