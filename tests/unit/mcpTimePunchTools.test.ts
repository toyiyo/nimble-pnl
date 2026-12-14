import { describe, it, expect } from 'vitest';
import { runTimePunchTool } from '../../supabase/functions/_shared/mcpTimePunchTools';
import { makeFakeSupabase, type Row } from './helpers/fakeMcpSupabase';

const RID = '11111111-1111-4111-8111-111111111111';
const E1 = 'e1111111-1111-4111-8111-111111111111';
const P1 = 'a1111111-1111-4111-8111-111111111111';
const P2 = 'a2222222-2222-4222-8222-222222222222';
const TZ = 'America/Chicago';
const NOW = new Date('2026-12-06T18:00:00Z');
const STAMP = '2026-12-05 15:00:00.5+00';

const OTHER = '99999999-9999-4999-8999-999999999999';
const EX = 'e9999999-9999-4999-8999-999999999999';
const PX = 'a9999999-9999-4999-8999-999999999999';

const PUNCHES: Row[] = [
  // A punch of another restaurant. No tool may read or change it.
  { id: PX, restaurant_id: OTHER, employee_id: EX, punch_type: 'clock_in', punch_time: '2026-12-05T15:30:00Z', notes: null, created_at: STAMP, updated_at: STAMP },
  { id: P1, restaurant_id: RID, employee_id: E1, punch_type: 'clock_in', punch_time: '2026-12-05T15:00:00Z', notes: null, created_at: STAMP, updated_at: STAMP },
  { id: P2, restaurant_id: RID, employee_id: E1, punch_type: 'clock_in', punch_time: '2026-12-05T15:02:00Z', notes: null, created_at: STAMP, updated_at: null },
];

function setup(rpc: Record<string, (args: Row) => { data: unknown; error: { code?: string; message: string } | null }> = {}) {
  const fake = makeFakeSupabase({
    tables: {
      employees: [{ id: E1, restaurant_id: RID, name: 'Ana', status: 'active' }, { id: EX, restaurant_id: OTHER, name: 'Xi', status: 'active' }],
      time_punches: PUNCHES,
    },
    rpc: {
      mcp_create_time_punch: (args) => ({ data: { status: 'created', punch_id: args.p_punch_id }, error: null }),
      mcp_update_time_punch: () => ({ data: { status: 'updated' }, error: null }),
      mcp_delete_time_punch: () => ({ data: { status: 'deleted' }, error: null }),
      ...rpc,
    },
  });
  return { ...fake, ctx: { supabase: fake.supabase, restaurantId: RID, tz: TZ, now: NOW, userRole: 'manager', userId: 'user-1' } };
}

type Ctx = ReturnType<typeof setup>['ctx'];

async function ok(name: string, args: Row, ctx: Ctx): Promise<Row> {
  const res = await runTimePunchTool(name, args, ctx);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.data;
}

async function err(name: string, args: Row, ctx: Ctx) {
  const res = await runTimePunchTool(name, args, ctx);
  if (res.ok) throw new Error('expected an error');
  return res.error;
}

async function confirm(name: string, args: Row, ctx: Ctx): Promise<Row> {
  const preview = await ok(name, { ...args, preview: true }, ctx);
  return ok(name, { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
}

describe('create_time_punch', () => {
  const args = { employee_id: E1, punch_type: 'clock_out', punch_time: '2026-12-05T17:30', reason: 'forgot to clock out' };

  it('previews the new punch in local time with the nearby punches', async () => {
    const { ctx, recorded } = setup();
    const data = await ok('create_time_punch', { ...args, preview: true }, ctx);
    expect(data.tz).toBe(TZ);
    expect(data.new_punch).toMatchObject({
      punch_type: 'clock_out',
      punch_time: { utc: '2026-12-05T23:30:00.000Z', local: 'Sat Dec 5, 5:30 PM' },
    });
    expect((data.nearby_punches as Row[]).map((p) => p.id)).toEqual([P1, P2]);
    expect(data.warnings).toEqual([]);
    expect(recorded.rpcs).toHaveLength(0);
  });

  it('confirms with the punch id of the preview, the reason, and the instant', async () => {
    const { ctx, recorded } = setup();
    const preview = await ok('create_time_punch', { ...args, preview: true }, ctx);
    const data = await ok('create_time_punch', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
    const call = recorded.rpcs.find((r) => r.name === 'mcp_create_time_punch')!;
    expect(call.args).toMatchObject({
      p_restaurant_id: RID,
      p_employee_id: E1,
      p_punch_type: 'clock_out',
      p_punch_time: '2026-12-05T23:30:00.000Z',
      p_notes: null,
      p_reason: 'forgot to clock out',
    });
    expect(data.punch_id).toBe(call.args.p_punch_id);
    // A replay of the same token sends the same id, so SQL gives 'duplicate'.
    await ok('create_time_punch', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
    const calls = recorded.rpcs.filter((r) => r.name === 'mcp_create_time_punch');
    expect(calls[1].args.p_punch_id).toBe(calls[0].args.p_punch_id);
  });

  it('warns about two punches of the same type in a row and a future time', async () => {
    const { ctx } = setup();
    const data = await ok(
      'create_time_punch',
      { ...args, punch_type: 'clock_in', punch_time: '2026-12-05T09:01', preview: true },
      ctx,
    );
    expect((data.warnings as Row[]).map((w) => w.type)).toEqual(['same_type_in_a_row', 'same_type_in_a_row']);
    const future = await ok('create_time_punch', { ...args, punch_time: '2026-12-07T10:00', preview: true }, ctx);
    expect((future.warnings as Row[]).map((w) => w.type)).toContain('future_time');
  });

  it.each([
    [{ reason: '' }, /reason/],
    [{ reason: undefined }, /reason/],
    [{ punch_type: 'lunch' }, /punch_type/],
    [{ punch_time: '2026-12-05T17:30:00Z' }, /local time/],
    [{ punch_time: '2026-02-30T10:00' }, /local time/],
  ])('refuses %j', async (patch, message) => {
    const { ctx } = setup();
    expect((await err('create_time_punch', { ...args, ...patch, preview: true }, ctx)).message).toMatch(message);
  });

  it('gives NOT_FOUND for an employee of another restaurant', async () => {
    const { ctx } = setup();
    const error = await err('create_time_punch', { ...args, employee_id: P1, preview: true }, ctx);
    expect(error.code).toBe('NOT_FOUND');
  });

  it('maps the 42501 of the function to TOOL_PERMISSION_DENIED', async () => {
    const { ctx } = setup({ mcp_create_time_punch: () => ({ data: null, error: { code: '42501', message: 'Only an owner' } }) });
    const preview = await ok('create_time_punch', { ...args, preview: true }, ctx);
    const error = await err('create_time_punch', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('TOOL_PERMISSION_DENIED');
  });
});

describe('update_time_punch', () => {
  it('previews before and after in local time and warns about the sequence', async () => {
    const { ctx } = setup();
    const data = await ok(
      'update_time_punch',
      { punch_id: P2, punch_type: 'clock_out', punch_time: '2026-12-05T17:00', reason: 'wrong type', preview: true },
      ctx,
    );
    expect(data.before).toMatchObject({ punch_type: 'clock_in', punch_time: { local: 'Sat Dec 5, 9:02 AM' } });
    expect(data.after).toMatchObject({ punch_type: 'clock_out', punch_time: { local: 'Sat Dec 5, 5:00 PM' } });
    expect(data.warnings).toEqual([]);
  });

  it('confirms with the stamp of the preview and only the given fields', async () => {
    const { ctx, recorded } = setup();
    await confirm('update_time_punch', { punch_id: P1, punch_time: '2026-12-05T08:55', reason: 'badge late' }, ctx);
    expect(recorded.rpcs.find((r) => r.name === 'mcp_update_time_punch')?.args).toEqual({
      p_restaurant_id: RID,
      p_punch_id: P1,
      p_expected_updated_at: STAMP,
      p_changes: { punch_time: '2026-12-05T14:55:00.000Z' },
      p_reason: 'badge late',
    });
  });

  it('clears the notes with an explicit null, in the preview and in the RPC', async () => {
    const { ctx, recorded, tables } = setup();
    tables.time_punches.find((p) => p.id === P1)!.notes = 'badge late';
    const preview = await ok('update_time_punch', { punch_id: P1, notes: null, reason: 'clear note', preview: true }, ctx);
    expect((preview.before as Row).notes).toBe('badge late');
    expect((preview.after as Row).notes).toBeNull();
    await ok('update_time_punch', { punch_id: P1, notes: null, reason: 'clear note', confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(recorded.rpcs.find((r) => r.name === 'mcp_update_time_punch')?.args.p_changes).toEqual({ notes: null });
  });

  it('uses created_at as the stamp of a punch with no updated_at', async () => {
    const { ctx, recorded } = setup();
    await confirm('update_time_punch', { punch_id: P2, notes: 'fixed', reason: 'note' }, ctx);
    expect(recorded.rpcs.find((r) => r.name === 'mcp_update_time_punch')?.args.p_expected_updated_at).toBe(STAMP);
  });

  it('refuses a change with no field and a change to the same value', async () => {
    const { ctx } = setup();
    expect((await err('update_time_punch', { punch_id: P1, reason: 'x', preview: true }, ctx)).message).toMatch(/Give/);
    expect(
      (await err('update_time_punch', { punch_id: P1, punch_time: '2026-12-05T09:00', reason: 'x', preview: true }, ctx)).message,
    ).toMatch(/Nothing changes/);
  });

  it('maps the PT409 of the function to STALE_PREVIEW', async () => {
    const { ctx } = setup({ mcp_update_time_punch: () => ({ data: null, error: { code: 'PT409', message: 'changed' } }) });
    const args = { punch_id: P1, notes: 'x', reason: 'y' };
    const preview = await ok('update_time_punch', { ...args, preview: true }, ctx);
    expect((await err('update_time_punch', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx)).code).toBe(
      'STALE_PREVIEW',
    );
  });

  it('gives PREVIEW_MISMATCH when the reason changes', async () => {
    const { ctx } = setup();
    const preview = await ok('update_time_punch', { punch_id: P1, notes: 'x', reason: 'y', preview: true }, ctx);
    const error = await err(
      'update_time_punch',
      { punch_id: P1, notes: 'x', reason: 'z', confirmed: true, preview_token: preview.preview_token },
      ctx,
    );
    expect(error.code).toBe('PREVIEW_MISMATCH');
  });
});

describe('delete_time_punch', () => {
  it('previews the punch and confirms with the stamp and the reason', async () => {
    const { ctx, recorded } = setup();
    const preview = await ok('delete_time_punch', { punch_id: P2, reason: 'double clock-in', preview: true }, ctx);
    expect(preview.punch).toMatchObject({ id: P2, punch_type: 'clock_in' });
    const data = await ok(
      'delete_time_punch',
      { punch_id: P2, reason: 'double clock-in', confirmed: true, preview_token: preview.preview_token },
      ctx,
    );
    expect(data).toMatchObject({ changed: true, status: 'deleted', punch_id: P2 });
    expect(recorded.rpcs.find((r) => r.name === 'mcp_delete_time_punch')?.args).toEqual({
      p_restaurant_id: RID,
      p_punch_id: P2,
      p_expected_updated_at: STAMP,
      p_reason: 'double clock-in',
    });
  });

  it('requires a reason', async () => {
    const { ctx } = setup();
    expect((await err('delete_time_punch', { punch_id: P2, preview: true }, ctx)).code).toBe('INVALID_ARGUMENTS');
  });

  it('gives NOT_FOUND for an unknown punch', async () => {
    const { ctx } = setup();
    expect((await err('delete_time_punch', { punch_id: E1, reason: 'x', preview: true }, ctx)).code).toBe('NOT_FOUND');
  });
});

describe('punch tools and other restaurants', () => {
  it('gives NOT_FOUND for the real ids of an employee and a punch of another restaurant', async () => {
    const { ctx } = setup();
    const create = { employee_id: EX, punch_type: 'clock_out', punch_time: '2026-12-05T17:30', reason: 'x', preview: true };
    expect((await err('create_time_punch', create, ctx)).code).toBe('NOT_FOUND');
    expect((await err('update_time_punch', { punch_id: PX, notes: 'x', reason: 'x', preview: true }, ctx)).code).toBe('NOT_FOUND');
    expect((await err('delete_time_punch', { punch_id: PX, reason: 'x', preview: true }, ctx)).code).toBe('NOT_FOUND');
  });

  it('leaves a punch of another restaurant out of the nearby punches, also with the same employee id', async () => {
    const { ctx, tables } = setup();
    // A foreign punch with the requested employee id, in the preview window.
    const PY = 'a8888888-8888-4888-8888-888888888888';
    tables.time_punches.push({ id: PY, restaurant_id: OTHER, employee_id: E1, punch_type: 'clock_in', punch_time: '2026-12-05T16:00:00Z', notes: null, created_at: STAMP, updated_at: STAMP });
    const data = await ok('create_time_punch', { employee_id: E1, punch_type: 'clock_out', punch_time: '2026-12-05T17:30', reason: 'x', preview: true }, ctx);
    const ids = (data.nearby_punches as Row[]).map((p) => p.id);
    expect(ids).toEqual([P1, P2]);
    expect(ids).not.toContain(PY);
  });
});

describe('create_time_punch replays', () => {
  const args = { employee_id: E1, punch_type: 'clock_out', punch_time: '2026-12-05T17:30', reason: 'forgot to clock out' };

  it.each(['duplicate', 'deleted'])('reports changed: false when the function gives %s', async (status) => {
    const { ctx } = setup({ mcp_create_time_punch: (a) => ({ data: { status, punch_id: a.p_punch_id }, error: null }) });
    const data = await confirm('create_time_punch', args, ctx);
    expect(data).toMatchObject({ changed: false, status });
    expect(data.message).toEqual(expect.any(String));
  });
});
