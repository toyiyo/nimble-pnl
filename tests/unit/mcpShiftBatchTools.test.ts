import { describe, it, expect, vi, afterEach } from 'vitest';
import { runShiftBatchTool, MAX_BATCH_CHANGES } from '../../supabase/functions/_shared/mcpShiftBatchTools';
import { makeFakeSupabase, type FakeOptions, type Row } from './helpers/fakeMcpSupabase';
import { showTime } from '../../supabase/functions/_shared/mcpScheduleWritePreview';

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

function setup(rpc: Record<string, RpcHandler> = {}, extraShifts: Row[] = [], more: Partial<FakeOptions> = {}) {
  const fake = makeFakeSupabase({
    ...more,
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
  return { ...fake, ctx: { supabase: fake.supabase, restaurantId: RID, tz: TZ, now: NOW, userRole: 'manager', userId: 'user-1' } };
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

  it.each([[{ changes: [] }], [{ changes: null }], [{}]])('refuses %j in the preview', async (args) => {
    const { ctx, recorded } = setup();
    expect((await err('batch_update_shifts', { ...args, preview: true }, ctx)).code).toBe('INVALID_ARGUMENTS');
    expect(recorded.rpcs.filter((r) => r.name === 'mcp_batch_update_shifts')).toHaveLength(0);
  });

  it('normalizes an upper-case employee_id before the preview and the write', async () => {
    const { ctx, recorded } = setup();
    await confirm('batch_update_shifts', { changes: [{ shift_id: S2, employee_id: EA.toUpperCase() }] }, ctx);
    const payload = recorded.rpcs.find((r) => r.name === 'mcp_batch_update_shifts')!.args.p_changes as Row[];
    expect(payload[0].employee_id).toBe(EA);
  });

  it('gives STALE_PREVIEW, not an args error, when a shift changed so the change no longer fits', async () => {
    const { ctx, recorded, tables } = setup();
    const args = { changes: [{ shift_id: S1, end: '2026-12-10T20:00' }] };
    const preview = await ok('batch_update_shifts', { ...args, preview: true }, ctx);
    const s1 = tables.shifts.find((x) => x.id === S1)!;
    s1.start_time = '2026-12-11T03:00:00Z';
    s1.end_time = '2026-12-11T05:00:00Z';
    s1.updated_at = '2026-12-02 10:00:00+00';
    const error = await err('batch_update_shifts', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('STALE_PREVIEW');
    expect(recorded.rpcs.filter((r) => r.name === 'mcp_batch_update_shifts')).toHaveLength(0);
  });

  it('names the change of a bad interval', async () => {
    const { ctx } = setup();
    const error = await err('batch_update_shifts', { changes: [{ shift_id: S1, end: '2026-12-10T08:00' }], preview: true }, ctx);
    expect(error).toMatchObject({ code: 'INVALID_ARGUMENTS', message: expect.stringMatching(/^change 1: end must be after start/) });
  });

  it('accepts a change of time on a shift of an inactive employee who keeps the shift', async () => {
    const S5 = 'a5555555-5555-4555-8555-555555555555';
    const { ctx } = setup({}, [shift(S5, EC, '2026-12-12T15:00:00Z', '2026-12-12T23:00:00Z')]);
    const keep = await ok('batch_update_shifts', { changes: [{ shift_id: S5, position: 'Host' }], preview: true }, ctx);
    expect(keep).toMatchObject({ preview: true, preview_token: expect.any(String) });
    const same = await ok('batch_update_shifts', { changes: [{ shift_id: S5, employee_id: EC, end: '2026-12-12T16:00' }], preview: true }, ctx);
    expect(same).toMatchObject({ preview: true, preview_token: expect.any(String) });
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

  it('uses the user id of the context and makes no Auth call', async () => {
    const { ctx, recorded, supabase } = setup();
    const own = { ...ctx, userId: 'mgr-9' };
    await confirm('approve_shift_trade', { trade_id: T1 }, own);
    await confirm('decline_shift_trade', { trade_id: T1 }, own);
    expect(recorded.rpcs.find((r) => r.name === 'approve_shift_trade')?.args.p_manager_user_id).toBe('mgr-9');
    expect(recorded.rpcs.find((r) => r.name === 'reject_shift_trade')?.args.p_manager_user_id).toBe('mgr-9');
    expect(supabase.auth.getUser).not.toHaveBeenCalled();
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

describe('shift trade failures', () => {
  afterEach(() => vi.restoreAllMocks());

  const moveOnApprove = (tables: Record<string, Row[]>) => () => {
    tables.shifts.find((s) => s.id === S3)!.employee_id = EA;
    return { data: { success: true }, error: null };
  };

  it.each([
    ['Unauthorized: schedule manage access required', 'TOOL_PERMISSION_DENIED'],
    ['Trade not found', 'NOT_FOUND'],
    ['Trade is not pending approval', 'STALE_PREVIEW'],
    ['No employee has accepted this trade', 'TRADE_FAILED'],
  ])('maps the trade RPC answer %j to %s and sends no notification', async (message, code) => {
    for (const [tool, rpc] of [['approve_shift_trade', 'approve_shift_trade'], ['decline_shift_trade', 'reject_shift_trade']] as const) {
      const { ctx, recorded } = setup({ [rpc]: () => ({ data: { success: false, error: message }, error: null }) });
      const preview = await ok(tool, { trade_id: T1, preview: true }, ctx);
      const error = await err(tool, { trade_id: T1, confirmed: true, preview_token: preview.preview_token }, ctx);
      expect(error.code).toBe(code);
      expect(recorded.invokes).toHaveLength(0);
    }
  });

  it('reports a failed notification when the invoke gives an error, and logs it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { ctx } = setup({}, [], { invoke: () => ({ data: null, error: { message: 'boom' } }) });
    const data = await confirm('decline_shift_trade', { trade_id: T1 }, ctx);
    expect(data.notification).toBe('failed');
    expect(log).toHaveBeenCalledWith(expect.stringContaining(T1), expect.anything());
  });

  it('reports a failed notification when every email fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { ctx } = setup({}, [], { invoke: () => ({ data: { success: true, email_sent: 0, email_failed: 2 }, error: null }) });
    const data = await confirm('decline_shift_trade', { trade_id: T1 }, ctx);
    expect(data).toMatchObject({ notification: 'failed', emails: { sent: 0, failed: 2 } });
  });

  it('reports no_email, not sent, when the notifier sends and fails no email', async () => {
    const { ctx } = setup({}, [], { invoke: () => ({ data: { success: true, email_sent: 0, email_failed: 0 }, error: null }) });
    const data = await confirm('decline_shift_trade', { trade_id: T1 }, ctx);
    expect(data).toMatchObject({ notification: 'no_email', emails: { sent: 0, failed: 0 } });
  });

  it('reports a partial notification when some emails fail', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { ctx } = setup({}, [], { invoke: () => ({ data: { success: true, email_sent: 1, email_failed: 1 }, error: null }) });
    const data = await confirm('decline_shift_trade', { trade_id: T1 }, ctx);
    expect(data).toMatchObject({ notification: 'partial', emails: { sent: 1, failed: 1 } });
  });

  it('returns approved and notifies when the read-back of the shift fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = setup();
    const { ctx, recorded, tables } = fake;
    const preview = await ok('approve_shift_trade', { trade_id: T1, preview: true }, ctx);
    // The approval saves. Then every read of shifts fails.
    const realFrom = ctx.supabase.from;
    const approveCtx = {
      ...ctx,
      supabase: {
        ...ctx.supabase,
        rpc: async (name: string, args: Row) => {
          const res = await ctx.supabase.rpc(name, args);
          if (name === 'approve_shift_trade') {
            moveOnApprove(tables)();
            ctx.supabase.from = ((table: string) =>
              table === 'shifts'
                ? makeFakeSupabase({ readErrors: { shifts: { message: 'read failed' } } }).supabase.from(table)
                : realFrom(table)) as typeof realFrom;
          }
          return res;
        },
        from: (table: string) => ctx.supabase.from(table),
      },
    };
    const data = await ok('approve_shift_trade', { trade_id: T1, confirmed: true, preview_token: preview.preview_token }, approveCtx);
    expect(data).toMatchObject({ status: 'approved', shift_moved: null, notification: 'sent' });
    expect(data.warning).toEqual(expect.any(String));
    expect(recorded.invokes).toHaveLength(1);
  });

  it('marks the reason and the manager note as user-written text', async () => {
    const { ctx } = setup();
    const data = await ok('list_shift_trades', {}, ctx);
    const [trade] = data.trades as Row[];
    expect(trade.reason).toBeUndefined();
    expect(trade.user_written_text).toEqual({ reason: 'family', manager_note: null });
  });
});

describe('shift tools and other restaurants', () => {
  const OTHER = '99999999-9999-4999-8999-999999999999';
  const SX = 'a9999999-9999-4999-8999-999999999999';
  const TX = 'f9999999-9999-4999-8999-999999999999';
  const foreign = () => {
    const fake = setup({}, [{ ...shift(SX, EA, '2026-12-13T15:00:00Z', '2026-12-13T23:00:00Z'), restaurant_id: OTHER }]);
    fake.tables.shift_trades.push({ ...TRADE, id: TX, restaurant_id: OTHER, offered_shift_id: SX });
    return fake;
  };

  it('gives SHIFT_NOT_FOUND for a shift of another restaurant in a swap and a batch', async () => {
    const { ctx } = foreign();
    expect((await err('swap_shifts', { shift_id_a: S1, shift_id_b: SX, preview: true }, ctx)).code).toBe('SHIFT_NOT_FOUND');
    expect((await err('batch_update_shifts', { changes: [{ shift_id: SX, position: 'Host' }], preview: true }, ctx)).code).toBe('SHIFT_NOT_FOUND');
  });

  it('never lists or approves a trade of another restaurant', async () => {
    const { ctx } = foreign();
    const data = await ok('list_shift_trades', { status: 'all' }, ctx);
    expect((data.trades as Row[]).map((t) => t.id)).toEqual([T1]);
    expect((await err('approve_shift_trade', { trade_id: TX, preview: true }, ctx)).code).toBe('NOT_FOUND');
    expect((await err('decline_shift_trade', { trade_id: TX, preview: true }, ctx)).code).toBe('NOT_FOUND');
  });
});

// ---------------------------------------------------------------------------
// Shift trade gaps (design 2026-12-20, D4 notices and D9)
// ---------------------------------------------------------------------------

const T2 = 'f2222222-2222-4222-8222-222222222222';
const OPEN_TRADE: Row = {
  id: T2, restaurant_id: RID, status: 'open', offered_shift_id: S2, offered_by_employee_id: EB,
  accepted_by_employee_id: null, target_employee_id: null, reason: 'doctor', manager_note: null,
  cancel_reason: null, created_at: '2026-12-02T11:00:00Z', updated_at: '2026-12-02T11:00:00Z',
};

function setupWithOpenTrade(rpc: Record<string, RpcHandler> = {}, more: Partial<FakeOptions> = {}) {
  const fake = setup({ manager_cancel_shift_trade: () => ({ data: { success: true }, error: null }), ...rpc }, [], more);
  fake.tables.shift_trades.push({ ...OPEN_TRADE });
  return fake;
}

describe('cancel_shift_trade (D9)', () => {
  it('previews an open trade with the trade view and a token, and writes nothing', async () => {
    const { ctx, recorded } = setupWithOpenTrade();
    const data = await ok('cancel_shift_trade', { trade_id: T2, preview: true }, ctx);
    expect(typeof data.preview_token).toBe('string');
    expect(data.trade).toMatchObject({ id: T2, status: 'open', offered_by: { id: EB, name: 'Bo' }, shift: { id: S2 } });
    expect(recorded.rpcs.filter((r) => r.name === 'manager_cancel_shift_trade')).toHaveLength(0);
    expect(recorded.invokes).toHaveLength(0);
  });

  it('refuses a trade that is not open with TRADE_NOT_OPEN', async () => {
    const { ctx } = setupWithOpenTrade();
    expect((await err('cancel_shift_trade', { trade_id: T1, preview: true }, ctx)).code).toBe('TRADE_NOT_OPEN');
  });

  it('cancels with manager_cancel_shift_trade and the note, then sends withdrawn', async () => {
    const { ctx, recorded } = setupWithOpenTrade();
    const data = await confirm('cancel_shift_trade', { trade_id: T2, manager_note: '  Short staffed  ' }, ctx);
    expect(recorded.rpcs.find((r) => r.name === 'manager_cancel_shift_trade')?.args).toEqual({
      p_trade_id: T2,
      p_manager_note: 'Short staffed',
    });
    expect(recorded.invokes).toEqual([{ name: 'send-shift-trade-notification', body: { tradeId: T2, action: 'withdrawn' } }]);
    expect(data).toMatchObject({ trade_id: T2, status: 'cancelled', notification: 'sent' });
  });

  it('maps the RPC code trade_not_open to STALE_PREVIEW and sends no notice', async () => {
    const { ctx, recorded } = setupWithOpenTrade({
      manager_cancel_shift_trade: () => ({ data: { success: false, code: 'trade_not_open', error: 'Trade is not open' }, error: null }),
    });
    const preview = await ok('cancel_shift_trade', { trade_id: T2, preview: true }, ctx);
    const error = await err('cancel_shift_trade', { trade_id: T2, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('STALE_PREVIEW');
    expect(recorded.invokes).toHaveLength(0);
  });
});

describe('checkTradeAnswer by code (D9)', () => {
  it('maps shift_reassigned from approve to the D9 text', async () => {
    const { ctx, recorded } = setup({
      approve_shift_trade: () => ({
        data: { success: false, code: 'shift_reassigned', error: 'This shift now belongs to another employee.' },
        error: null,
      }),
    });
    const preview = await ok('approve_shift_trade', { trade_id: T1, preview: true }, ctx);
    const error = await err('approve_shift_trade', { trade_id: T1, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('SHIFT_REASSIGNED');
    expect(error.message).toBe('This shift now belongs to another employee. The trade is cancelled.');
    expect(recorded.invokes).toHaveLength(0);
  });

  it('maps trade_changed to STALE_PREVIEW', async () => {
    const { ctx } = setup({
      reject_shift_trade: () => ({
        data: { success: false, code: 'trade_changed', error: 'Trade is no longer pending approval' },
        error: null,
      }),
    });
    const preview = await ok('decline_shift_trade', { trade_id: T1, preview: true }, ctx);
    const error = await err('decline_shift_trade', { trade_id: T1, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('STALE_PREVIEW');
  });
});

describe('list_shift_trades reasons (D9)', () => {
  it('returns cancel_reason and the newest 3 pickup refusals of each trade', async () => {
    const refusal = {
      trade_id: T2, employee_id: EA, employee_name: 'Ana', attempts: 2,
      reasons: [{ code: 'overlap', message: 'Overlaps another shift' }], updated_at: '2026-12-04T18:30:00Z',
    };
    const { ctx, recorded, tables } = setupWithOpenTrade({
      get_trade_pickup_refusals: () => ({ data: [refusal], error: null }),
    });
    tables.shift_trades.push({ ...OPEN_TRADE, id: T1.replace('f111', 'f333'), status: 'cancelled', cancel_reason: 'manager' });
    const data = await ok('list_shift_trades', { status: 'all' }, ctx);
    const trades = data.trades as Row[];
    expect(trades.find((t) => t.status === 'cancelled')).toMatchObject({ cancel_reason: 'manager', pickup_refusals: [] });
    expect(trades.find((t) => t.id === T2)).toMatchObject({
      cancel_reason: null,
      pickup_refusals: [
        { employee: { id: EA, name: 'Ana' }, at: showTime(refusal.updated_at, TZ), attempts: 2, reasons: refusal.reasons },
      ],
    });
    const call = recorded.rpcs.find((r) => r.name === 'get_trade_pickup_refusals');
    expect(call?.args.p_per_trade).toBe(3);
    expect([...(call?.args.p_trade_ids as string[])].sort()).toEqual(trades.map((t) => t.id).sort());
  });

  it('returns the trades with a note when the refusals read fails', async () => {
    const { ctx } = setupWithOpenTrade({
      get_trade_pickup_refusals: () => ({ data: null, error: { message: 'timeout' } }),
    });
    const data = await ok('list_shift_trades', { status: 'all' }, ctx);
    const trades = data.trades as Row[];
    expect(trades.length).toBeGreaterThan(0);
    expect(trades.every((t) => t.pickup_refusals === null)).toBe(true);
    expect(data.pickup_refusals_note).toBe('The pickup refusals did not load. Try again later.');
  });
});

describe('the trade text of an employee change (D9)', () => {
  const tradeDetail = (change: Row) => (change.conflicts as Row[]).find((c) => c.type === 'open_trade')?.detail;

  it('says the trade is cancelled when the shift moves to another employee', async () => {
    const { ctx } = setupWithOpenTrade();
    const data = await ok('batch_update_shifts', { changes: [{ shift_id: S2, employee_id: EA }], preview: true }, ctx);
    expect(tradeDetail((data.changes as Row[])[0])).toBe(`the open trade ${T2} is cancelled: the shift moves to another employee`);
  });

  it('keeps the trade with the holder for a change of time', async () => {
    const { ctx } = setupWithOpenTrade();
    const data = await ok('batch_update_shifts', { changes: [{ shift_id: S2, start: '2026-12-10T10:00' }], preview: true }, ctx);
    expect(tradeDetail((data.changes as Row[])[0])).toBe(`the open trade ${T2} stays with the current holder`);
  });

  it('does not list the approved trade itself in the approve preview', async () => {
    const { ctx } = setup();
    const data = await ok('approve_shift_trade', { trade_id: T1, preview: true }, ctx);
    expect(tradeDetail(data.change as Row)).toBeUndefined();
  });
});

describe('batch_update_shifts withdrawn notices (D4)', () => {
  const ids = Array.from({ length: 7 }, (_, i) => `b${i}000000-0000-4000-8000-000000000000`);
  const tradeIds = Array.from({ length: 7 }, (_, i) => `c${i}000000-0000-4000-8000-000000000000`);
  const shifts = ids.map((id, i) =>
    shift(id, EB, `2026-12-${String(12 + i).padStart(2, '0')}T15:00:00Z`, `2026-12-${String(12 + i).padStart(2, '0')}T23:00:00Z`),
  );

  it('sends at most 5 notices at the same time and one for each cancelled trade', async () => {
    let inFlight = 0;
    let most = 0;
    const holder: { tables?: Record<string, Row[]> } = {};
    const fake = setup(
      {
        // The fake has no trigger. Cancel the trades as the reassign trigger does.
        mcp_batch_update_shifts: () => {
          for (const t of holder.tables!.shift_trades) {
            if (tradeIds.includes(String(t.id))) Object.assign(t, { status: 'cancelled', cancel_reason: 'shift_reassigned' });
          }
          return { data: { shifts: [] }, error: null };
        },
      },
      shifts,
      {
        invoke: async () => {
          inFlight += 1;
          most = Math.max(most, inFlight);
          await new Promise((r) => setTimeout(r, 5));
          inFlight -= 1;
          return { data: { success: true }, error: null };
        },
      },
    );
    holder.tables = fake.tables;
    ids.forEach((id, i) =>
      fake.tables.shift_trades.push({ ...OPEN_TRADE, id: tradeIds[i], offered_shift_id: id }),
    );
    const data = await confirm('batch_update_shifts', { changes: ids.map((id) => ({ shift_id: id, employee_id: EA })) }, fake.ctx);
    const withdrawn = fake.recorded.invokes.filter((v) => (v.body as Row).action === 'withdrawn');
    expect(withdrawn.map((v) => (v.body as Row).tradeId).sort()).toEqual([...tradeIds].sort());
    expect(most).toBeLessThanOrEqual(5);
    expect(most).toBeGreaterThan(1);
    expect((data.trade_notices as Row[]).map((n) => n.notification)).toEqual(Array(7).fill('sent'));
  });

  it('sends no notice for a trade that stays open', async () => {
    const { ctx, recorded } = setupWithOpenTrade();
    const data = await confirm('batch_update_shifts', { changes: [{ shift_id: S2, start: '2026-12-10T10:00' }] }, ctx);
    expect(recorded.invokes.filter((v) => (v.body as Row).action === 'withdrawn')).toHaveLength(0);
    expect(data.trade_notices ?? []).toEqual([]);
  });
});
