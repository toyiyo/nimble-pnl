import { describe, it, expect } from 'vitest';
import { hoursOnDay, runTipTool, splitByWeights } from '../../supabase/functions/_shared/mcpTipTools';
import { makeFakeSupabase, type Row } from './helpers/fakeMcpSupabase';

const RID = '11111111-1111-4111-8111-111111111111';
const E1 = 'e1111111-1111-4111-8111-111111111111'; // Ana, in the saved team.
const E2 = 'e2222222-2222-4222-8222-222222222222'; // Bo, eligible, not in the team.
const E3 = 'e3333333-3333-4333-8333-333333333333'; // Cy, salaried: never eligible.
const E4 = 'e4444444-4444-4444-8444-444444444444'; // Di, eligible, a trainee.
const SPLIT = '5a111111-1111-4111-8111-111111111111';
const SETTINGS = '5e111111-1111-4111-8111-111111111111';
const TZ = 'America/Chicago';
const DAY = '2026-12-05';
const NOW = new Date('2026-12-07T03:00:00Z');
const STAMP = '2026-12-06T10:00:00.123456+00:00';

const EMPLOYEES: Row[] = [
  { id: E1, restaurant_id: RID, name: 'Ana', position: 'Server', status: 'active', compensation_type: 'hourly', tip_eligible: true },
  { id: E2, restaurant_id: RID, name: 'Bo', position: 'Server', status: 'active', compensation_type: 'hourly', tip_eligible: null },
  { id: E3, restaurant_id: RID, name: 'Cy', position: 'Chef', status: 'active', compensation_type: 'salary', tip_eligible: true },
  { id: E4, restaurant_id: RID, name: 'Di', position: 'Busser', status: 'active', compensation_type: 'hourly', tip_eligible: true },
];

function punch(id: string, employee_id: string, punch_time: string, punch_type: string): Row {
  return { id, restaurant_id: RID, employee_id, punch_time, punch_type };
}

// Dec 5 in Chicago is UTC-6. Ana 16:00-22:00 (6 h), Bo 17:00-21:00 (4 h),
// Cy 10:00-20:00 (10 h, salaried), Di 18:00-20:00 (2 h).
const PUNCHES: Row[] = [
  punch('p1', E1, '2026-12-05T22:00:00Z', 'clock_in'),
  punch('p2', E1, '2026-12-06T04:00:00Z', 'clock_out'),
  punch('p3', E2, '2026-12-05T23:00:00Z', 'clock_in'),
  punch('p4', E2, '2026-12-06T03:00:00Z', 'clock_out'),
  punch('p5', E3, '2026-12-05T16:00:00Z', 'clock_in'),
  punch('p6', E3, '2026-12-06T02:00:00Z', 'clock_out'),
  punch('p7', E4, '2026-12-06T00:00:00Z', 'clock_in'),
  punch('p8', E4, '2026-12-06T02:00:00Z', 'clock_out'),
];

type RpcFn = (args: Row) => { data: unknown; error: { code?: string; message: string } | null };

function setup(opts: { splits?: Row[]; rpc?: Record<string, RpcFn>; team?: string[]; settings?: boolean } = {}) {
  const fake = makeFakeSupabase({
    tables: {
      employees: EMPLOYEES,
      time_punches: PUNCHES,
      tip_splits: opts.splits ?? [],
      tip_split_items: [],
      tip_pool_settings:
        opts.settings === false
          ? []
          : [{ id: SETTINGS, restaurant_id: RID, active: true, enabled_employee_ids: opts.team ?? [E1], updated_at: STAMP }],
    },
    rpc: {
      mcp_save_tip_split: (args) => ({ data: { split_id: SPLIT, status: args.p_status }, error: null }),
      ...opts.rpc,
    },
    applyUpdates: true,
  });
  const ctx = { supabase: fake.supabase, restaurantId: RID, tz: TZ, now: NOW, userRole: 'manager' };
  return { ...fake, ctx };
}

type Ctx = ReturnType<typeof setup>['ctx'];

async function ok(name: string, args: Row, ctx: Ctx): Promise<Row> {
  const res = await runTipTool(name, args, ctx);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.data;
}

async function err(name: string, args: Row, ctx: Ctx) {
  const res = await runTipTool(name, args, ctx);
  if (res.ok) throw new Error('expected an error');
  return res.error;
}

async function confirm(name: string, args: Row, ctx: Ctx) {
  const preview = await ok(name, { ...args, preview: true }, ctx);
  return runTipTool(name, { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
}

describe('splitByWeights', () => {
  it('splits by weight and gives the odd cents by the largest remainder', () => {
    expect(splitByWeights(10000, [6, 4])).toEqual([6000, 4000]);
    expect(splitByWeights(100, [1, 1, 1])).toEqual([33, 33, 34]);
    expect(splitByWeights(100, [0, 0])).toEqual([50, 50]);
    expect(splitByWeights(100, [])).toEqual([]);
  });
});

describe('allocate_tips', () => {
  const args = { split_date: DAY, total_amount: 100, exclude: [{ employee_id: E4, reason: 'Trainee shift' }] };

  it('previews an hours split of the team plus each eligible employee with hours, in dollars', async () => {
    const { ctx, recorded } = setup();
    const data = await ok('allocate_tips', { ...args, preview: true }, ctx);
    expect(data.tz).toBe(TZ);
    expect(data.preview_token).toEqual(expect.any(String));
    const shares = (data.shares as Row[]).map((s) => [(s.employee as Row).name, s.hours, s.amount]);
    expect(shares).toEqual(expect.arrayContaining([['Ana', 6, 60], ['Bo', 4, 40]]));
    expect(shares).toHaveLength(2);
    expect(data.excluded).toEqual([{ employee: { id: E4, name: 'Di' }, hours: 2, reason: 'Trainee shift' }]);
    expect(recorded.rpcs.filter((r) => r.name === 'mcp_save_tip_split')).toHaveLength(0);
  });

  it('writes the split, the items in cents, and the exclusion row in one RPC on confirm', async () => {
    const { ctx, recorded } = setup();
    const res = await confirm('allocate_tips', args, ctx);
    expect(res.ok).toBe(true);
    const call = recorded.rpcs.find((r) => r.name === 'mcp_save_tip_split')!;
    expect(call.args).toMatchObject({
      p_restaurant_id: RID,
      p_split_date: DAY,
      p_expected_split_id: null,
      p_expected_updated_at: null,
      p_total_amount: 10000,
      p_share_method: 'hours',
      p_status: 'draft',
      p_exclusions: [{ employee_id: E4, reason: 'Trainee shift' }],
    });
    const items = (call.args.p_items as Row[]).map((i) => [i.employee_id, i.amount]);
    expect(items).toEqual(expect.arrayContaining([[E1, 6000], [E2, 4000]]));
    expect(recorded.writes).toHaveLength(0);
  });

  it('adds an eligible employee with hours and no exclusion to an hours split', async () => {
    const { ctx } = setup();
    const data = await ok('allocate_tips', { split_date: DAY, total_amount: 120, preview: true }, ctx);
    const names = (data.shares as Row[]).map((s) => (s.employee as Row).name).sort();
    expect(names).toEqual(['Ana', 'Bo', 'Di']);
  });

  it('gives TIP_PARTICIPANT_MISSING for a manual split that leaves out eligible employees with hours', async () => {
    const { ctx } = setup();
    const error = await err(
      'allocate_tips',
      { split_date: DAY, total_amount: 100, share_method: 'manual', amounts: [{ employee_id: E1, amount: 100 }], preview: true },
      ctx,
    );
    expect(error.code).toBe('TIP_PARTICIPANT_MISSING');
    const missing = (error as unknown as Row).missing as Row[];
    expect(missing.map((m) => m.name).sort()).toEqual(['Bo', 'Di']);
  });

  it('accepts a manual split when each left-out employee has an exclusion with a reason', async () => {
    const { ctx, recorded } = setup();
    const res = await confirm(
      'allocate_tips',
      {
        split_date: DAY,
        total_amount: 100,
        share_method: 'manual',
        amounts: [{ employee_id: E1, amount: 70 }, { employee_id: E2, amount: 30 }],
        exclude: [{ employee_id: E4, reason: 'Trainee shift' }],
        status: 'approved',
      },
      ctx,
    );
    expect(res.ok).toBe(true);
    const call = recorded.rpcs.find((r) => r.name === 'mcp_save_tip_split')!;
    expect(call.args.p_status).toBe('approved');
    expect((call.args.p_items as Row[]).every((i) => i.manually_edited === true)).toBe(true);
  });

  it('refuses a manual split whose amounts do not add up to the total', async () => {
    const { ctx } = setup();
    const error = await err(
      'allocate_tips',
      { split_date: DAY, total_amount: 100, share_method: 'manual', amounts: [{ employee_id: E1, amount: 90 }], preview: true },
      ctx,
    );
    expect(error.code).toBe('INVALID_ARGUMENTS');
  });

  it('needs a reason for each exclusion', async () => {
    const { ctx } = setup();
    const error = await err('allocate_tips', { split_date: DAY, total_amount: 100, exclude: [{ employee_id: E4, reason: '  ' }], preview: true }, ctx);
    expect(error.code).toBe('INVALID_ARGUMENTS');
    expect(error.message).toMatch(/reason is required/);
  });

  it('refuses an exclusion of an employee who is not eligible or has no hours', async () => {
    const { ctx } = setup();
    const error = await err('allocate_tips', { split_date: DAY, total_amount: 100, exclude: [{ employee_id: E3, reason: 'Salaried' }], preview: true }, ctx);
    expect(error.code).toBe('INVALID_ARGUMENTS');
  });

  it('refuses an approved split with TIP_SPLIT_APPROVED and an archived split with TIP_SPLIT_LOCKED', async () => {
    const approved = setup({ splits: [{ id: SPLIT, restaurant_id: RID, split_date: DAY, status: 'approved', total_amount: 5000, updated_at: STAMP }] });
    expect((await err('allocate_tips', { ...args, preview: true }, approved.ctx)).code).toBe('TIP_SPLIT_APPROVED');
    const archived = setup({ splits: [{ id: SPLIT, restaurant_id: RID, split_date: DAY, status: 'archived', total_amount: 5000, updated_at: STAMP }] });
    expect((await err('allocate_tips', { ...args, preview: true }, archived.ctx)).code).toBe('TIP_SPLIT_LOCKED');
  });

  it('replaces a draft split and sends its id and stamp for the check', async () => {
    const { ctx, recorded } = setup({ splits: [{ id: SPLIT, restaurant_id: RID, split_date: DAY, status: 'draft', total_amount: 5000, updated_at: STAMP }] });
    const res = await confirm('allocate_tips', args, ctx);
    expect(res.ok).toBe(true);
    const call = recorded.rpcs.find((r) => r.name === 'mcp_save_tip_split')!;
    expect(call.args.p_expected_split_id).toBe(SPLIT);
    expect(call.args.p_expected_updated_at).toBe(STAMP);
  });

  it('gives STALE_PREVIEW when the hours change after the preview', async () => {
    const { ctx, tables, recorded } = setup();
    const preview = await ok('allocate_tips', { ...args, preview: true }, ctx);
    tables.time_punches.push(punch('p9', E2, '2026-12-06T03:00:00Z', 'clock_in'), punch('p10', E2, '2026-12-06T04:00:00Z', 'clock_out'));
    const error = await err('allocate_tips', { ...args, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('STALE_PREVIEW');
    expect(recorded.rpcs.filter((r) => r.name === 'mcp_save_tip_split')).toHaveLength(0);
  });

  it('maps PT409 from the RPC to STALE_PREVIEW and P0001 to TIP_SPLIT_LOCKED', async () => {
    const stale = setup({ rpc: { mcp_save_tip_split: () => ({ data: null, error: { code: 'PT409', message: 'changed' } }) } });
    const a = await confirm('allocate_tips', args, stale.ctx);
    expect(a.ok ? null : a.error.code).toBe('STALE_PREVIEW');
    const locked = setup({ rpc: { mcp_save_tip_split: () => ({ data: null, error: { code: 'P0001', message: 'approved' } }) } });
    const b = await confirm('allocate_tips', args, locked.ctx);
    expect(b.ok ? null : b.error.code).toBe('TIP_SPLIT_LOCKED');
  });

  it('needs a preview_token for a confirm', async () => {
    const { ctx } = setup();
    expect((await err('allocate_tips', { ...args, confirmed: true }, ctx)).code).toBe('PREVIEW_REQUIRED');
  });
});

describe('reopen_tip_split', () => {
  const approved = () => [{ id: SPLIT, restaurant_id: RID, split_date: DAY, status: 'approved', total_amount: 5000, updated_at: STAMP, approved_by: 'user-1' }];

  it('previews and reopens an approved split, with a filter on status approved', async () => {
    const { ctx, recorded, tables } = setup({ splits: approved() });
    const preview = await ok('reopen_tip_split', { split_id: SPLIT, preview: true }, ctx);
    expect(preview).toMatchObject({ tz: TZ, new_status: 'draft', split: { id: SPLIT, total: 50, status: 'approved' } });
    const res = await runTipTool('reopen_tip_split', { split_id: SPLIT, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(res.ok).toBe(true);
    const write = recorded.writes.find((w) => w.table === 'tip_splits')!;
    expect(write.filters).toEqual(expect.arrayContaining([['eq', 'status', 'approved'], ['eq', 'updated_at', STAMP]]));
    expect(write.values).toEqual({ status: 'draft', approved_by: null, approved_at: null });
    expect(tables.tip_splits[0].status).toBe('draft');
  });

  it('refuses an archived split with TIP_SPLIT_LOCKED and a draft split with INVALID_ARGUMENTS', async () => {
    const archived = setup({ splits: [{ ...approved()[0], status: 'archived' }] });
    expect((await err('reopen_tip_split', { split_id: SPLIT, preview: true }, archived.ctx)).code).toBe('TIP_SPLIT_LOCKED');
    const draft = setup({ splits: [{ ...approved()[0], status: 'draft' }] });
    expect((await err('reopen_tip_split', { split_id: SPLIT, preview: true }, draft.ctx)).code).toBe('INVALID_ARGUMENTS');
  });

  it('gives TIP_SPLIT_LOCKED when the split is archived after the preview', async () => {
    const { ctx, tables, recorded } = setup({ splits: approved() });
    const preview = await ok('reopen_tip_split', { split_id: SPLIT, preview: true }, ctx);
    tables.tip_splits[0].status = 'archived';
    const error = await err('reopen_tip_split', { split_id: SPLIT, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('TIP_SPLIT_LOCKED');
    expect(tables.tip_splits[0].status).toBe('archived');
    expect(recorded.writes).toHaveLength(1);
  });

  it('gives STALE_PREVIEW when the approved split changed after the preview', async () => {
    const { ctx, tables } = setup({ splits: approved() });
    const preview = await ok('reopen_tip_split', { split_id: SPLIT, preview: true }, ctx);
    tables.tip_splits[0].updated_at = '2026-12-06T11:00:00Z';
    const error = await err('reopen_tip_split', { split_id: SPLIT, confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('STALE_PREVIEW');
  });

  it('gives NOT_FOUND for an unknown split', async () => {
    const { ctx } = setup();
    expect((await err('reopen_tip_split', { split_id: SPLIT, preview: true }, ctx)).code).toBe('NOT_FOUND');
  });
});

describe('set_tip_pool_participants', () => {
  it('previews the added and removed employees, then saves the team with a stamp check', async () => {
    const { ctx, recorded, tables } = setup({ team: [E1] });
    const preview = await ok('set_tip_pool_participants', { employee_ids: [E2, E4], preview: true }, ctx);
    expect(preview.added).toEqual([{ id: E2, name: 'Bo' }, { id: E4, name: 'Di' }]);
    expect(preview.removed).toEqual([{ id: E1, name: 'Ana' }]);
    const res = await runTipTool(
      'set_tip_pool_participants',
      { employee_ids: [E2, E4], confirmed: true, preview_token: preview.preview_token },
      ctx,
    );
    expect(res.ok && res.data.team_size).toBe(2);
    const write = recorded.writes.find((w) => w.table === 'tip_pool_settings')!;
    expect(write.filters).toEqual(expect.arrayContaining([['eq', 'id', SETTINGS], ['eq', 'updated_at', STAMP]]));
    expect(tables.tip_pool_settings[0].enabled_employee_ids).toEqual([E2, E4]);
  });

  it('refuses an employee who is not tip eligible', async () => {
    const { ctx } = setup();
    const error = await err('set_tip_pool_participants', { employee_ids: [E3], preview: true }, ctx);
    expect(error.code).toBe('INVALID_ARGUMENTS');
    expect(error.message).toMatch(/Cy/);
  });

  it('refuses a bad id and a restaurant with no settings', async () => {
    expect((await err('set_tip_pool_participants', { employee_ids: ['nope'], preview: true }, setup().ctx)).code).toBe('INVALID_ARGUMENTS');
    expect((await err('set_tip_pool_participants', { employee_ids: [E1], preview: true }, setup({ settings: false }).ctx)).code).toBe('NOT_FOUND');
  });

  it('gives STALE_PREVIEW when the settings changed after the preview', async () => {
    const { ctx, tables } = setup();
    const preview = await ok('set_tip_pool_participants', { employee_ids: [E2], preview: true }, ctx);
    tables.tip_pool_settings[0].updated_at = '2026-12-06T12:00:00Z';
    const error = await err('set_tip_pool_participants', { employee_ids: [E2], confirmed: true, preview_token: preview.preview_token }, ctx);
    expect(error.code).toBe('STALE_PREVIEW');
  });
});

describe('hoursOnDay', () => {
  it('reads every page of punches past the 1000-row cap', async () => {
    // 1,200 zero-length punches of another person early on Dec 5 come first.
    const filler = Array.from({ length: 1200 }, (_, i) =>
      punch(`f${String(i).padStart(4, '0')}`, 'ghost', '2026-12-05T07:00:00Z', i % 2 === 0 ? 'clock_in' : 'clock_out'),
    );
    const fake = makeFakeSupabase({ maxRows: 1000, tables: { time_punches: [...filler, ...PUNCHES] } });
    const ctx = { supabase: fake.supabase, restaurantId: RID, tz: TZ, now: NOW, userRole: 'manager' };

    const hours = await hoursOnDay(ctx, DAY);

    expect(hours).toEqual({ [E1]: 6, [E2]: 4, [E3]: 10, [E4]: 2 });
    expect(fake.recorded.reads.filter((r) => r.table === 'time_punches')).toHaveLength(2);
  });
});
