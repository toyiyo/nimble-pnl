import { describe, it, expect } from 'vitest';
import { runEmployeeTool } from '../../supabase/functions/_shared/mcpEmployeeTools';
import { makeFakeSupabase, type Row } from './helpers/fakeMcpSupabase';

const RID = '11111111-1111-4111-8111-111111111111';
const E1 = 'e1111111-1111-4111-8111-111111111111';
const E2 = 'e2222222-2222-4222-8222-222222222222';
const E3 = 'e3333333-3333-4333-8333-333333333333';
const TZ = 'America/Chicago';
// 2026-12-07 03:00 UTC is 2026-12-06 21:00 in Chicago.
const NOW = new Date('2026-12-07T03:00:00Z');
const STAMP = '2026-12-01 10:00:00.123456+00';

const EMPLOYEES: Row[] = [
  {
    id: E1, restaurant_id: RID, name: 'Ana', position: 'Server', area: 'FOH', status: 'active', is_active: true,
    employment_type: 'full_time', compensation_type: 'hourly', hourly_rate: 1500, salary_amount: null,
    pay_period_type: null, contractor_payment_amount: null, contractor_payment_interval: null,
    hire_date: '2025-01-10', tip_eligible: true, requires_time_punch: true, updated_at: STAMP,
  },
  {
    id: E2, restaurant_id: RID, name: 'Bo', position: 'Cook', area: 'BOH', status: 'inactive', is_active: false,
    employment_type: 'part_time', compensation_type: 'hourly', hourly_rate: 1600, updated_at: STAMP,
    deactivated_at: '2026-11-01T15:00:00Z',
  },
  {
    id: E3, restaurant_id: RID, name: 'Cy', position: 'Chef', status: 'active', is_active: true,
    employment_type: 'full_time', compensation_type: 'daily_rate', updated_at: STAMP,
  },
];

const SHIFTS: Row[] = [
  { id: 's1', restaurant_id: RID, employee_id: E1, status: 'scheduled', start_time: '2026-12-08T15:00:00Z', end_time: '2026-12-08T23:00:00Z', position: 'Server', updated_at: STAMP },
  { id: 's2', restaurant_id: RID, employee_id: E1, status: 'scheduled', start_time: '2026-12-01T15:00:00Z', end_time: '2026-12-01T23:00:00Z', position: 'Server' },
  { id: 's3', restaurant_id: RID, employee_id: E1, status: 'cancelled', start_time: '2026-12-09T15:00:00Z', end_time: '2026-12-09T23:00:00Z', position: 'Server' },
];

const OTHER = '99999999-9999-4999-8999-999999999999';
const EX = 'e9999999-9999-4999-8999-999999999999';
/** An employee and a shift of another restaurant. No tool may read or change them. */
const FOREIGN_EMPLOYEE: Row = {
  id: EX, restaurant_id: OTHER, name: 'Xi', position: 'Server', status: 'active', is_active: true,
  employment_type: 'full_time', compensation_type: 'hourly', hourly_rate: 1500, updated_at: STAMP,
};
const FOREIGN_SHIFT: Row = {
  id: 'sx', restaurant_id: OTHER, employee_id: E1, status: 'scheduled', start_time: '2026-12-10T15:00:00Z', end_time: '2026-12-10T23:00:00Z', position: 'Server',
};

function setup(opts: {
  pay?: boolean;
  rpc?: Record<string, (args: Row) => { data: unknown; error: { code?: string; message: string } | null }>;
  employees?: Row[];
  maxRows?: number;
} = {}) {
  const fake = makeFakeSupabase({
    maxRows: opts.maxRows,
    tables: { employees_secure: [...(opts.employees ?? EMPLOYEES), FOREIGN_EMPLOYEE], shifts: [...SHIFTS, FOREIGN_SHIFT] },
    caps: { 'view:pay_rates': opts.pay !== false },
    rpc: {
      mcp_update_employee: (args) => ({
        data: { employee_id: args.p_employee_id, updated_at: '2026-12-07T03:00:01Z', history_written: 'hourly_rate' in (args.p_changes as Row) },
        error: null,
      }),
      ...opts.rpc,
    },
  });
  const ctx = { supabase: fake.supabase, restaurantId: RID, tz: TZ, now: NOW, userRole: 'owner', userId: 'user-1' };
  return { ...fake, ctx };
}

async function ok(name: string, args: Row, ctx: ReturnType<typeof setup>['ctx']): Promise<Row> {
  const res = await runEmployeeTool(name, args, ctx);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.data;
}

async function err(name: string, args: Row, ctx: ReturnType<typeof setup>['ctx']) {
  const res = await runEmployeeTool(name, args, ctx);
  if (res.ok) throw new Error('expected an error');
  return res.error;
}

describe('list_employees', () => {
  it('lists the active employees by default, with pay in dollars', async () => {
    const { ctx } = setup();
    const data = await ok('list_employees', {}, ctx);
    expect(data.tz).toBe(TZ);
    expect(data.pay_hidden).toBe(false);
    const rows = data.employees as Row[];
    expect(rows.map((r) => r.name)).toEqual(['Ana', 'Cy']);
    expect(rows[0].hourly_rate).toBe(15);
  });

  it('filters by status inactive and all, and counts a terminated employee as inactive', async () => {
    const terminated: Row = {
      id: 'e4444444-4444-4444-8444-444444444444', restaurant_id: RID, name: 'Di', position: 'Host', status: 'terminated', is_active: false,
      employment_type: 'part_time', compensation_type: 'hourly', hourly_rate: 1400, updated_at: STAMP,
    };
    const { ctx } = setup({ employees: [...EMPLOYEES, terminated] });
    const names = async (args: Row) => ((await ok('list_employees', args, ctx)).employees as Row[]).map((r) => r.name);
    expect(await names({})).toEqual(['Ana', 'Cy']);
    expect(await names({ status: 'inactive' })).toEqual(['Bo', 'Di']);
    expect(await names({ status: 'all' })).toEqual(['Ana', 'Bo', 'Cy', 'Di']);
  });

  it('shows deactivated_at in restaurant local time', async () => {
    const { ctx } = setup();
    const rows = (await ok('list_employees', { status: 'inactive' }, ctx)).employees as Row[];
    expect(rows[0].deactivated_at).toBe('Sun Nov 1, 9:00 AM');
  });

  it('leaves out the pay fields without view:pay_rates', async () => {
    const { ctx, recorded } = setup({ pay: false });
    const data = await ok('list_employees', {}, ctx);
    expect(data.pay_hidden).toBe(true);
    expect((data.employees as Row[])[0]).not.toHaveProperty('hourly_rate');
    expect(recorded.reads[0].columns).not.toContain('hourly_rate');
  });

  it('filters by position', async () => {
    const { ctx } = setup();
    expect((await ok('list_employees', { status: 'all', position: 'Cook' }, ctx)).count).toBe(1);
  });

  it('refuses a bad status', async () => {
    const { ctx } = setup();
    expect((await err('list_employees', { status: 'gone' }, ctx)).code).toBe('INVALID_ARGUMENTS');
  });
});

describe('update_employee', () => {
  it('previews a plain change with no history row and writes nothing', async () => {
    const { ctx, recorded } = setup();
    const data = await ok('update_employee', { employee_id: E1, position: 'Host', preview: true }, ctx);
    expect(data.changes).toEqual([{ field: 'position', before: 'Server', after: 'Host' }]);
    expect(data.compensation_history).toEqual({ written: false });
    expect(recorded.rpcs.filter((r) => r.name === 'mcp_update_employee')).toHaveLength(0);
  });

  it('previews a rate change with the default effective date in the restaurant zone', async () => {
    const { ctx } = setup();
    const data = await ok('update_employee', { employee_id: E1, hourly_rate: 17.5, preview: true }, ctx);
    expect(data.changes).toEqual([{ field: 'hourly_rate', before: 15, after: 17.5 }]);
    // NOW is 2026-12-07 in UTC and 2026-12-06 in Chicago.
    expect(data.compensation_history).toEqual({ written: true, effective_date: '2026-12-06' });
  });

  it('confirms with one RPC call that holds the cents, the stamp, and the date', async () => {
    const { ctx, recorded } = setup();
    const args = { employee_id: E1, hourly_rate: 17.5, position: 'Lead' };
    const preview = await ok('update_employee', { ...args, preview: true }, ctx);
    const data = await ok('update_employee', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(data).toMatchObject({ changed: true, compensation_history_written: true, effective_date: '2026-12-06' });
    const calls = recorded.rpcs.filter((r) => r.name === 'mcp_update_employee');
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual({
      p_restaurant_id: RID,
      p_employee_id: E1,
      p_expected_updated_at: STAMP,
      p_changes: { position: 'Lead', hourly_rate: 1750 },
      p_effective_date: '2026-12-06',
    });
  });

  it('sends no pay key for a rate that does not change', async () => {
    const { ctx, recorded } = setup();
    const args = { employee_id: E1, hourly_rate: 15, position: 'Lead' };
    const preview = await ok('update_employee', { ...args, preview: true }, ctx);
    await ok('update_employee', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(recorded.rpcs.find((r) => r.name === 'mcp_update_employee')?.args.p_changes).toEqual({ position: 'Lead' });
  });

  it('adds the amount of the new type to a type change', async () => {
    const { ctx } = setup();
    const res = await runEmployeeTool('update_employee', { employee_id: E1, compensation_type: 'salary', preview: true }, ctx);
    expect(res).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } });
    const data = await ok(
      'update_employee',
      { employee_id: E1, compensation_type: 'salary', salary_amount: 2000, pay_period_type: 'bi-weekly', preview: true },
      ctx,
    );
    expect((data.changes as Row[]).map((c) => c.field)).toEqual(['compensation_type', 'pay_period_type', 'salary_amount']);
  });

  it('accepts a contractor change with an interval, and 0.01 as the smallest amount', async () => {
    const { ctx, recorded } = setup();
    const args = { employee_id: E1, compensation_type: 'contractor', contractor_payment_amount: 0.01, contractor_payment_interval: 'per-job' };
    const data = await ok('update_employee', { ...args, preview: true }, ctx);
    expect((data.changes as Row[]).map((c) => c.field)).toContain('contractor_payment_interval');
    await ok('update_employee', { ...args, confirmed: true, preview_token: data.preview_token }, ctx);
    const changes = recorded.rpcs.find((r) => r.name === 'mcp_update_employee')?.args.p_changes as Row;
    // $0.01 is 1 cent.
    expect(changes.contractor_payment_amount).toBe(1);
    expect(changes.contractor_payment_interval).toBe('per-job');
  });

  it('refuses a pay change without view:pay_rates', async () => {
    const { ctx } = setup({ pay: false });
    const error = await err('update_employee', { employee_id: E1, hourly_rate: 20, preview: true }, ctx);
    expect(error).toMatchObject({ code: 'TOOL_PERMISSION_DENIED', required_capability: 'view:pay_rates' });
  });

  it('allows a plain change without view:pay_rates', async () => {
    const { ctx } = setup({ pay: false });
    const data = await ok('update_employee', { employee_id: E1, position: 'Host', preview: true }, ctx);
    expect(data.changes).toHaveLength(1);
  });

  it('refuses a daily rate employee pay change', async () => {
    const { ctx } = setup();
    expect((await err('update_employee', { employee_id: E3, hourly_rate: 20, preview: true }, ctx)).message).toMatch(/daily rate/);
  });

  it.each([
    [{ employee_id: E1 }, /at least one field/],
    [{ employee_id: E1, position: 'Server' }, /Nothing changes/],
    [{ employee_id: E1, hourly_rate: -1 }, /more than 0/],
    [{ employee_id: E1, hourly_rate: 0 }, /more than 0/],
    [{ employee_id: E1, hourly_rate: null }, /more than 0/],
    [{ employee_id: E1, hourly_rate: 0.004 }, /more than 0/],
    [{ employee_id: E1, compensation_type: 'contractor', contractor_payment_amount: 500 }, /contractor_payment_interval/],
    [{ employee_id: E1, employment_type: 'seasonal' }, /employment_type/],
    [{ employee_id: E1, hire_date: '2026-02-30' }, /hire_date/],
    [{ employee_id: 'nope', name: 'X' }, /UUID/],
  ])('refuses %j', async (args, message) => {
    const { ctx } = setup();
    expect((await err('update_employee', { ...args, preview: true }, ctx)).message).toMatch(message);
  });

  it('gives NOT_FOUND for an unknown employee', async () => {
    const { ctx } = setup();
    const error = await err('update_employee', { employee_id: E2.replace('e2', 'f2'), name: 'X', preview: true }, ctx);
    expect(error.code).toBe('NOT_FOUND');
  });

  it('gives STALE_PREVIEW when the employee changed after the preview', async () => {
    const { ctx, tables } = setup();
    const args = { employee_id: E1, position: 'Lead' };
    const preview = await ok('update_employee', { ...args, preview: true }, ctx);
    tables.employees_secure[0].updated_at = '2026-12-06T12:00:00Z';
    expect((await err('update_employee', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx)).code).toBe(
      'STALE_PREVIEW',
    );
  });

  it('maps the PT409 of the RPC to STALE_PREVIEW', async () => {
    const { ctx } = setup({ rpc: { mcp_update_employee: () => ({ data: null, error: { code: 'PT409', message: 'stale' } }) } });
    const args = { employee_id: E1, position: 'Lead' };
    const preview = await ok('update_employee', { ...args, preview: true }, ctx);
    expect((await err('update_employee', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx)).code).toBe(
      'STALE_PREVIEW',
    );
  });

  it('gives PREVIEW_MISMATCH when the args change', async () => {
    const { ctx } = setup();
    const preview = await ok('update_employee', { employee_id: E1, position: 'Lead', preview: true }, ctx);
    const error = await err('update_employee', { employee_id: E1, position: 'Host', confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('PREVIEW_MISMATCH');
  });
});

describe('set_employee_status', () => {
  it('previews a deactivation with the future scheduled shifts in local time', async () => {
    const { ctx } = setup();
    const data = await ok('set_employee_status', { employee_id: E1, status: 'inactive', reason: 'moved', preview: true }, ctx);
    expect(data.termination_date).toBe('2026-12-06');
    expect((data.shifts_to_cancel as Row[]).map((s) => s.id)).toEqual(['s1']);
    expect((data.shifts_to_cancel as { start: { local: string } }[])[0].start.local).toBe('Tue Dec 8, 9:00 AM');
  });

  it('lists no shifts when remove_from_future_shifts is false', async () => {
    const { ctx } = setup();
    const data = await ok(
      'set_employee_status',
      { employee_id: E1, status: 'inactive', remove_from_future_shifts: false, preview: true },
      ctx,
    );
    expect(data.shifts_to_cancel).toEqual([]);
  });

  it('calls mcp_deactivate_employee with the (id, updated_at) pairs of the preview shifts on confirm', async () => {
    const { ctx, recorded } = setup();
    const args = { employee_id: E1, status: 'inactive', reason: 'moved', termination_date: '2026-12-10' };
    const preview = await ok('set_employee_status', { ...args, preview: true }, ctx);
    await ok('set_employee_status', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(recorded.rpcs.find((r) => r.name === 'mcp_deactivate_employee')?.args).toEqual({
      p_restaurant_id: RID,
      p_employee_id: E1,
      p_reason: 'moved',
      p_termination_date: '2026-12-10',
      p_expected_shifts: [{ id: 's1', updated_at: STAMP }],
    });
    expect(recorded.rpcs.filter((r) => r.name === 'deactivate_employee')).toHaveLength(0);
  });

  it('calls deactivate_employee when the shifts stay', async () => {
    const { ctx, recorded, supabase } = setup();
    const own = { ...ctx, userId: 'owner-9' };
    const args = { employee_id: E1, status: 'inactive', remove_from_future_shifts: false, termination_date: '2026-12-10' };
    const preview = await ok('set_employee_status', { ...args, preview: true }, own);
    await ok('set_employee_status', { ...args, confirmed: true, preview_token: preview.preview_token }, own);
    expect(recorded.rpcs.find((r) => r.name === 'deactivate_employee')?.args).toEqual({
      p_employee_id: E1,
      p_deactivated_by: 'owner-9',
      p_reason: null,
      p_remove_from_future_shifts: false,
      p_termination_date: '2026-12-10',
    });
    expect(supabase.auth.getUser).not.toHaveBeenCalled();
  });

  it('maps the PT409 of mcp_deactivate_employee to STALE_PREVIEW', async () => {
    const { ctx } = setup({ rpc: { mcp_deactivate_employee: () => ({ data: null, error: { code: 'PT409', message: 'stale' } }) } });
    const args = { employee_id: E1, status: 'inactive' };
    const preview = await ok('set_employee_status', { ...args, preview: true }, ctx);
    const error = await err('set_employee_status', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('STALE_PREVIEW');
  });

  it('calls reactivate_employee on confirm', async () => {
    const { ctx, recorded } = setup();
    const args = { employee_id: E2, status: 'active' };
    const preview = await ok('set_employee_status', { ...args, preview: true }, ctx);
    await ok('set_employee_status', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(recorded.rpcs.find((r) => r.name === 'reactivate_employee')?.args).toEqual({
      p_employee_id: E2,
      p_reactivated_by: 'user-1',
      p_new_hourly_rate: null,
    });
  });

  it('refuses the same status', async () => {
    const { ctx } = setup();
    expect((await err('set_employee_status', { employee_id: E1, status: 'active', preview: true }, ctx)).message).toMatch(/already/);
  });

  it('maps the 42501 of the RPC to TOOL_PERMISSION_DENIED', async () => {
    const { ctx } = setup({ rpc: { reactivate_employee: () => ({ data: null, error: { code: '42501', message: 'Access denied' } }) } });
    const args = { employee_id: E2, status: 'active' };
    const preview = await ok('set_employee_status', { ...args, preview: true }, ctx);
    const error = await err('set_employee_status', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('TOOL_PERMISSION_DENIED');
  });

  it('gives STALE_PREVIEW when the employee changed after the preview', async () => {
    const { ctx, tables } = setup();
    const args = { employee_id: E2, status: 'active' };
    const preview = await ok('set_employee_status', { ...args, preview: true }, ctx);
    tables.employees_secure[1].updated_at = '2026-12-06T12:00:00Z';
    const error = await err('set_employee_status', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('STALE_PREVIEW');
  });
});

describe('employee tools and other restaurants', () => {
  it('never lists, updates, or deactivates an employee of another restaurant', async () => {
    const { ctx } = setup();
    const all = (await ok('list_employees', { status: 'all' }, ctx)).employees as Row[];
    expect(all.map((r) => r.id)).not.toContain(EX);
    expect((await err('update_employee', { employee_id: EX, position: 'Host', preview: true }, ctx)).code).toBe('NOT_FOUND');
    expect((await err('set_employee_status', { employee_id: EX, status: 'inactive', preview: true }, ctx)).code).toBe('NOT_FOUND');
  });

  it('does not show a shift of another restaurant in the deactivation preview', async () => {
    const { ctx } = setup();
    const data = await ok('set_employee_status', { employee_id: E1, status: 'inactive', preview: true }, ctx);
    expect((data.shifts_to_cancel as Row[]).map((s) => s.id)).toEqual(['s1']);
  });
});

describe('employee tool limits', () => {
  it('lists every employee past the 1000-row cap', async () => {
    const many = Array.from({ length: 1205 }, (_, i) => ({
      id: `e${String(i).padStart(7, '0')}-0000-4000-8000-000000000000`, restaurant_id: RID, name: `N${String(i).padStart(5, '0')}`,
      position: 'Server', status: 'active', is_active: true, employment_type: 'full_time', compensation_type: 'hourly', updated_at: STAMP,
    }));
    const { ctx } = setup({ employees: many, maxRows: 1000 });
    const data = await ok('list_employees', {}, ctx);
    expect(data.count).toBe(1205);
    expect((data.employees as Row[])).toHaveLength(1205);
  });

  it('gives STALE_PREVIEW when a future shift is added after the deactivation preview', async () => {
    const { ctx, tables, recorded } = setup();
    const args = { employee_id: E1, status: 'inactive' };
    const preview = await ok('set_employee_status', { ...args, preview: true }, ctx);
    tables.shifts.push({ id: 's9', restaurant_id: RID, employee_id: E1, status: 'scheduled', start_time: '2026-12-12T15:00:00Z', end_time: '2026-12-12T23:00:00Z', position: 'Server' });
    const error = await err('set_employee_status', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('STALE_PREVIEW');
    expect(recorded.rpcs.filter((r) => r.name === 'mcp_deactivate_employee')).toHaveLength(0);
  });
});
