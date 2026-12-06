import { describe, it, expect } from 'vitest';
import { runShiftBatchTool, MAX_BATCH_CHANGES } from '../../supabase/functions/_shared/mcpShiftBatchTools';
import { makeFakeSupabase, type Row } from './helpers/fakeMcpSupabase';

const RID = '11111111-1111-4111-8111-111111111111';
const EA = 'e1111111-1111-4111-8111-111111111111';
const EB = 'e2222222-2222-4222-8222-222222222222';
const EC = 'e3333333-3333-4333-8333-333333333333';
const S1 = 'a1111111-1111-4111-8111-111111111111';
const S2 = 'a2222222-2222-4222-8222-222222222222';
const S3 = 'a3333333-3333-4333-8333-333333333333';
const T1 = 'f1111111-1111-4111-8111-111111111111';
const TZ = 'America/Chicago';
const NOW = new Date('2026-12-06T18:00:00Z');
const STAMP = '2026-12-01 10:00:00.123456+00';

function shift(id: string, employee_id: string, start: string, end: string, extra: Row = {}): Row {
  return {
    id, restaurant_id: RID, employee_id, start_time: start, end_time: end, break_duration: 0, position: 'Server',
    notes: null, status: 'scheduled', is_published: false, locked: false, recurrence_parent_id: null,
    is_recurring: false, updated_at: STAMP, ...extra,
  };
}

const SHIFTS: Row[] = [
  // S1 and S2 are at the same time with different employees.
  shift(S1, EA, '2026-12-10T15:00:00Z', '2026-12-10T23:00:00Z', { is_published: true }),
  shift(S2, EB, '2026-12-10T15:00:00Z', '2026-12-10T23:00:00Z'),
  shift(S3, EB, '2026-12-11T15:00:00Z', '2026-12-11T23:00:00Z'),
];

const EMPLOYEES: Row[] = [
  { id: EA, restaurant_id: RID, name: 'Ana', is_active: true, date_of_birth: null, is_minor: false },
  { id: EB, restaurant_id: RID, name: 'Bo', is_active: true, date_of_birth: null, is_minor: false },
  { id: EC, restaurant_id: RID, name: 'Cy', is_active: false, date_of_birth: null, is_minor: false },
];

const TRADE: Row = {
  id: T1, restaurant_id: RID, status: 'pending_approval', offered_shift_id: S3, offered_by_employee_id: EB,
  accepted_by_employee_id: EA, target_employee_id: null, reason: 'family', manager_note: null,
  created_at: '2026-12-02T10:00:00Z', updated_at: '2026-12-03T10:00:00Z',
};

type RpcHandler = (args: Row) => { data: unknown; error: { code?: string; message: string } | null };

function setup(rpc: Record<string, RpcHandler> = {}, extraShifts: Row[] = []) {
  const fake = makeFakeSupabase({
    tables: {
      shifts: [...SHIFTS, ...extraShifts],
      employees_secure: EMPLOYEES,
      employees: EMPLOYEES,
      shift_trades: [TRADE],
    },
    rpc: {
      mcp_swap_shifts: () => ({ data: { shifts: [] }, error: null }),
      mcp_batch_update_shifts: () => ({ data: { shifts: [] }, error: null }),
      approve_shift_trade: () => ({ data: { success: true }, error: null }),
      reject_shift_trade: () => ({ data: { success: true }, error: null }),
      ...rpc,
    },
  });
  return { ...fake, ctx: { supabase: fake.supabase, restaurantId: RID, tz: TZ, now: NOW, userRole: 'manager' } };
}

type Ctx = ReturnType<typeof setup>['ctx'];

async function ok(name: string, args: Row, ctx: Ctx): Promise<Row> {
  const res = await runShiftBatchTool(name, args, ctx);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.data;
}

async function err(name: string, args: Row, ctx: Ctx) {
  const res = await runShiftBatchTool(name, args, ctx);
  if (res.ok) throw new Error('expected an error');
  return res.error;
}

async function confirm(name: string, args: Row, ctx: Ctx): Promise<Row> {
  const preview = await ok(name, { ...args, preview: true }, ctx);
  return ok(name, { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
}

const conflictTypes = (change: Row) => (change.conflicts as Row[]).map((c) => c.type);

describe('swap_shifts', () => {
  it('shows no false overlap for two shifts at the same time', async () => {
    const { ctx } = setup();
    const data = await ok('swap_shifts', { shift_id_a: S1, shift_id_b: S2, preview: true }, ctx);
    const changes = data.changes as Row[];
    expect(changes.map((c) => (c.after as { employee: { id: string } }).employee.id)).toEqual([EB, EA]);
    // Bo gets S1, and Bo has S2 no more after the swap. No overlap.
    expect(conflictTypes(changes[0])).not.toContain('overlap');
    expect(conflictTypes(changes[1])).not.toContain('overlap');
    expect(data.notifications).toMatchObject({ status: 'pending' });
  });

  it('shows a real overlap with a third shift', async () => {
    const extra = shift('a4444444-4444-4444-8444-444444444444', EB, '2026-12-10T16:00:00Z', '2026-12-10T20:00:00Z');
    const { ctx } = setup({}, [extra]);
    const data = await ok('swap_shifts', { shift_id_a: S1, shift_id_b: S2, preview: true }, ctx);
    const first = (data.changes as Row[])[0];
    expect((first.conflicts as Row[]).find((c) => c.type === 'overlap')).toMatchObject({ new: true, other_id: extra.id });
  });

  it('confirms with one RPC call that holds both stamps', async () => {
    const { ctx, recorded } = setup();
    const data = await confirm('swap_shifts', { shift_id_a: S1, shift_id_b: S2 }, ctx);
    expect(data.changed).toBe(true);
    expect(recorded.rpcs.find((r) => r.name === 'mcp_swap_shifts')?.args).toEqual({
      p_restaurant_id: RID,
      p_shift_a: S1,
      p_expected_a: STAMP,
      p_shift_b: S2,
      p_expected_b: STAMP,
    });
  });

  it('refuses the same shift, the same employee, and an unknown shift', async () => {
    const { ctx } = setup();
    expect((await err('swap_shifts', { shift_id_a: S1, shift_id_b: S1, preview: true }, ctx)).code).toBe('INVALID_ARGUMENTS');
    expect((await err('swap_shifts', { shift_id_a: S2, shift_id_b: S3, preview: true }, ctx)).message).toMatch(/same employee/);
    expect((await err('swap_shifts', { shift_id_a: S1, shift_id_b: T1, preview: true }, ctx)).code).toBe('SHIFT_NOT_FOUND');
  });

  it('maps the PT409 of the RPC to STALE_PREVIEW', async () => {
    const { ctx } = setup({ mcp_swap_shifts: () => ({ data: null, error: { code: 'PT409', message: 'changed' } }) });
    const preview = await ok('swap_shifts', { shift_id_a: S1, shift_id_b: S2, preview: true }, ctx);
    const error = await err('swap_shifts', { shift_id_a: S1, shift_id_b: S2, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('STALE_PREVIEW');
  });
});

describe('batch_update_shifts', () => {
  it('previews all the changes with one token and writes nothing', async () => {
    const { ctx, recorded } = setup();
    const data = await ok(
      'batch_update_shifts',
      { changes: [{ shift_id: S1, start: '2026-12-10T10:00' }, { shift_id: S3, employee_id: EA }], preview: true },
      ctx,
    );
    expect(data.count).toBe(2);
    expect(typeof data.preview_token).toBe('string');
    const first = (data.changes as Row[])[0];
    expect((first.after as { start: { local: string } }).start.local).toBe('Thu Dec 10, 10:00 AM');
    expect(data.notifications).toMatchObject({ status: 'pending' });
    expect(recorded.rpcs.filter((r) => r.name === 'mcp_batch_update_shifts')).toHaveLength(0);
  });

  it('confirms 50 changes in one RPC call with the full new values', async () => {
    const many = Array.from({ length: MAX_BATCH_CHANGES }, (_, i) =>
      shift(`b${String(i).padStart(7, '0')}-1111-4111-8111-111111111111`, EA, `2026-12-${String(14 + (i % 7)).padStart(2, '0')}T15:00:00Z`, `2026-12-${String(14 + (i % 7)).padStart(2, '0')}T16:00:00Z`),
    );
    const { ctx, recorded } = setup({}, many);
    const changes = many.map((s) => ({ shift_id: s.id, position: 'Host' }));
    const data = await confirm('batch_update_shifts', { changes }, ctx);
    expect(data).toMatchObject({ changed: true, updated: 50 });
    const calls = recorded.rpcs.filter((r) => r.name === 'mcp_batch_update_shifts');
    expect(calls).toHaveLength(1);
    const payload = calls[0].args.p_changes as Row[];
    expect(payload).toHaveLength(50);
    expect(payload[0]).toEqual({
      id: many[0].id,
      expected_updated_at: STAMP,
      employee_id: EA,
      start_time: '2026-12-14T15:00:00Z',
      end_time: '2026-12-14T16:00:00Z',
      break_duration: 0,
      position: 'Host',
      notes: null,
    });
  });

  it('refuses 51 changes, a duplicate id, and an empty change', async () => {
    const { ctx } = setup();
    const changes = Array.from({ length: 51 }, () => ({ shift_id: S1, position: 'Host' }));
    expect((await err('batch_update_shifts', { changes, preview: true }, ctx)).message).toMatch(/1 to 50/);
    expect(
      (await err('batch_update_shifts', { changes: [{ shift_id: S1, position: 'A' }, { shift_id: S1, position: 'B' }], preview: true }, ctx)).message,
    ).toMatch(/more than one time/);
    expect((await err('batch_update_shifts', { changes: [{ shift_id: S1 }], preview: true }, ctx)).message).toMatch(/at least one field/);
  });

  it('names the change of a bad interval', async () => {
    const { ctx } = setup();
    const error = await err('batch_update_shifts', { changes: [{ shift_id: S1, end: '2026-12-10T08:00' }], preview: true }, ctx);
    expect(error).toMatchObject({ code: 'INVALID_ARGUMENTS', message: expect.stringMatching(/^change 1: end must be after start/) });
  });

  it('refuses an inactive employee', async () => {
    const { ctx } = setup();
    const error = await err('batch_update_shifts', { changes: [{ shift_id: S1, employee_id: EC }], preview: true }, ctx);
    expect(error.code).toBe('EMPLOYEE_NOT_FOUND');
  });

  it('maps the PT409 of the RPC to STALE_PREVIEW', async () => {
    const { ctx } = setup({ mcp_batch_update_shifts: () => ({ data: null, error: { code: 'PT409', message: 'changed' } }) });
    const args = { changes: [{ shift_id: S1, position: 'Host' }] };
    const preview = await ok('batch_update_shifts', { ...args, preview: true }, ctx);
    expect((await err('batch_update_shifts', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx)).code).toBe(
      'STALE_PREVIEW',
    );
  });
});

describe('shift trades', () => {
  it('lists the pending trades with the shift in local time and the names', async () => {
    const { ctx } = setup();
    const data = await ok('list_shift_trades', {}, ctx);
    const [trade] = data.trades as Row[];
    expect(trade).toMatchObject({
      id: T1,
      status: 'pending_approval',
      offered_by: { id: EB, name: 'Bo' },
      accepted_by: { id: EA, name: 'Ana' },
      shift: { id: S3, start: { local: 'Fri Dec 11, 9:00 AM' } },
    });
    expect((await ok('list_shift_trades', { status: 'approved' }, ctx)).count).toBe(0);
  });

  it('previews the approval with the conflicts of the accepter', async () => {
    const { ctx } = setup();
    const data = await ok('approve_shift_trade', { trade_id: T1, preview: true }, ctx);
    expect(data.change).toMatchObject({ shift_id: S3, after: { employee: { id: EA, name: 'Ana' } } });
  });

  it('approves, checks that the shift moved, and notifies', async () => {
    const { ctx, recorded, tables } = setup({
      approve_shift_trade: () => {
        tables.shifts.find((s) => s.id === S3)!.employee_id = EA;
        return { data: { success: true }, error: null };
      },
    });
    const data = await confirm('approve_shift_trade', { trade_id: T1, manager_note: 'ok' }, ctx);
    expect(data).toMatchObject({ status: 'approved', shift_moved: true, new_holder: EA, notification: 'sent' });
    expect(recorded.rpcs.find((r) => r.name === 'approve_shift_trade')?.args).toEqual({
      p_trade_id: T1,
      p_manager_user_id: 'user-1',
      p_manager_note: 'ok',
      p_override: false,
    });
    expect(recorded.invokes).toEqual([{ name: 'send-shift-trade-notification', body: { tradeId: T1, action: 'approved' } }]);
  });

  it('gives POLICY_WARNING with the warnings and sends no notification', async () => {
    const warnings = [{ rule: 'overlap', mode: 'warn', message: 'The accepting employee already has a shift.' }];
    const { ctx, recorded } = setup({
      approve_shift_trade: () => ({ data: { success: false, code: 'policy_warning', warnings }, error: null }),
    });
    const preview = await ok('approve_shift_trade', { trade_id: T1, preview: true }, ctx);
    const error = await err('approve_shift_trade', { trade_id: T1, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error).toMatchObject({ code: 'POLICY_WARNING', warnings });
    expect(recorded.invokes).toHaveLength(0);
  });

  it('sends override true after a preview with override', async () => {
    const { ctx, recorded } = setup();
    await confirm('approve_shift_trade', { trade_id: T1, override: true }, ctx);
    expect(recorded.rpcs.find((r) => r.name === 'approve_shift_trade')?.args.p_override).toBe(true);
  });

  it('gives STALE_PREVIEW when the trade changed after the preview', async () => {
    const { ctx, tables } = setup();
    const preview = await ok('approve_shift_trade', { trade_id: T1, preview: true }, ctx);
    tables.shift_trades[0].updated_at = '2026-12-06T12:00:00Z';
    const error = await err('approve_shift_trade', { trade_id: T1, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('STALE_PREVIEW');
  });

  it('refuses a trade that is not pending', async () => {
    const { ctx, tables } = setup();
    tables.shift_trades[0].status = 'open';
    expect((await err('approve_shift_trade', { trade_id: T1, preview: true }, ctx)).code).toBe('TRADE_NOT_PENDING');
  });

  it('declines with reject_shift_trade and notifies', async () => {
    const { ctx, recorded } = setup();
    const data = await confirm('decline_shift_trade', { trade_id: T1, manager_note: 'short staffed' }, ctx);
    expect(data).toMatchObject({ status: 'rejected', notification: 'sent' });
    expect(recorded.rpcs.find((r) => r.name === 'reject_shift_trade')?.args).toEqual({
      p_trade_id: T1,
      p_manager_user_id: 'user-1',
      p_manager_note: 'short staffed',
    });
    expect(recorded.invokes[0]).toEqual({ name: 'send-shift-trade-notification', body: { tradeId: T1, action: 'rejected' } });
  });
});
