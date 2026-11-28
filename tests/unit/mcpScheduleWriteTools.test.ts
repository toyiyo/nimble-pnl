import { describe, it, expect, beforeEach } from 'vitest';

import {
  buildPreview,
  loadShiftForWrite,
  previewTokenInputFor,
  ShiftWriteError,
  SHIFT_WRITE_COLUMNS,
} from '../../supabase/functions/_shared/mcpScheduleWriteTools';
import { checkPreviewToken } from '../../supabase/functions/_shared/mcpScheduleWritePreview';

type Row = Record<string, unknown>;

interface FakeState {
  rows: Record<string, Row[]>;
  caps: Record<string, boolean>;
  rpcCalls: { name: string; args: Row }[];
  rpcData: Record<string, unknown>;
  selects: { table: string; columns: string; eqs: [string, unknown][] }[];
}

const state: FakeState = { rows: {}, caps: {}, rpcCalls: [], rpcData: {}, selects: [] };

/** A fake Supabase client. It applies eq, neq, in, gte, lte, and limit to in-memory rows. */
function makeSupabase() {
  return {
    rpc: async (name: string, args: Row) => {
      state.rpcCalls.push({ name, args });
      if (name === 'user_has_capability') {
        return { data: state.caps[String(args.p_capability)] ?? false, error: null };
      }
      return { data: state.rpcData[name] ?? [], error: null };
    },
    from: (table: string) => {
      const filters: ((r: Row) => boolean)[] = [];
      const call = { table, columns: '', eqs: [] as [string, unknown][] };
      state.selects.push(call);
      let max = Infinity;
      const result = () => ({
        data: (state.rows[table] ?? []).filter((r) => filters.every((f) => f(r))).slice(0, max),
        error: null,
      });
      const chain: Record<string, unknown> = {
        select: (c: string) => ((call.columns = c), chain),
        eq: (c: string, v: unknown) => (call.eqs.push([c, v]), filters.push((r) => r[c] === v), chain),
        neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), chain),
        in: (c: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[c])), chain),
        gte: (c: string, v: string) => (filters.push((r) => Date.parse(String(r[c])) >= Date.parse(v)), chain),
        lte: (c: string, v: string) => (filters.push((r) => Date.parse(String(r[c])) <= Date.parse(v)), chain),
        lt: (c: string, v: string) => (filters.push((r) => Date.parse(String(r[c])) < Date.parse(v)), chain),
        gt: (c: string, v: string) => (filters.push((r) => Date.parse(String(r[c])) > Date.parse(v)), chain),
        order: () => chain,
        range: () => chain,
        limit: (n: number) => ((max = n), chain),
        maybeSingle: async () => {
          const { data } = result();
          return { data: data[0] ?? null, error: null };
        },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
          Promise.resolve(result()).then(res, rej),
      };
      return chain;
    },
  };
}

const RID = 'r-1';
const OTHER_RID = 'r-2';
const TZ = 'America/Chicago';
const NOW = new Date('2026-11-28T15:00:00Z');
const CTX = { restaurantId: RID, tz: TZ, now: NOW };

function shift(id: string, over: Row = {}): Row {
  return {
    id,
    restaurant_id: RID,
    employee_id: 'e-ana',
    start_time: '2026-12-01T22:00:00.123456+00:00',
    end_time: '2026-12-02T04:00:00+00:00',
    break_duration: 30,
    position: 'Server',
    notes: null,
    status: 'scheduled',
    is_published: true,
    locked: true,
    recurrence_parent_id: null,
    is_recurring: false,
    updated_at: '2026-11-27T10:00:00.654321+00:00',
    ...over,
  };
}

function employee(id: string, name: string, over: Row = {}): Row {
  return {
    id,
    restaurant_id: RID,
    name,
    date_of_birth: null,
    is_minor: false,
    is_active: true,
    status: 'active',
    ...over,
  };
}

beforeEach(() => {
  state.rows = {
    shifts: [shift('s-1'), shift('s-x', { restaurant_id: OTHER_RID })],
    employees_secure: [
      employee('e-ana', 'Ana'),
      employee('e-ben', 'Ben'),
      employee('e-old', 'Old', { is_active: false, status: 'inactive' }),
    ],
    shift_trades: [],
    staffing_settings: [],
  };
  state.caps = { 'view:pay_rates': false, 'view:pos_sales': false };
  state.rpcCalls = [];
  state.rpcData = {};
  state.selects = [];
});

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ShiftWriteError) return e.code;
    throw e;
  }
  return 'no error';
}

describe('loadShiftForWrite', () => {
  it('reads one shift by restaurant_id and id with the write columns', async () => {
    const row = await loadShiftForWrite(makeSupabase(), RID, 's-1');
    expect(row.id).toBe('s-1');
    expect(row.updated_at).toBe('2026-11-27T10:00:00.654321+00:00');
    const call = state.selects.find((s) => s.table === 'shifts')!;
    expect(call.columns).toBe(SHIFT_WRITE_COLUMNS);
    expect(call.eqs).toEqual(expect.arrayContaining([['restaurant_id', RID], ['id', 's-1']]));
  });

  it('gives SHIFT_NOT_FOUND for a shift of another restaurant', async () => {
    expect(await codeOf(loadShiftForWrite(makeSupabase(), RID, 's-x'))).toBe('SHIFT_NOT_FOUND');
  });

  it('gives SHIFT_NOT_FOUND for an unknown id', async () => {
    expect(await codeOf(loadShiftForWrite(makeSupabase(), RID, 'nope'))).toBe('SHIFT_NOT_FOUND');
  });
});

describe('buildPreview errors', () => {
  it('gives SHIFT_NOT_FOUND for a cross-restaurant id', async () => {
    const args = { shift_id: 's-x', start: '2026-12-01T15:00', notify: true };
    expect(await codeOf(buildPreview(makeSupabase(), CTX, 'update_shift', args))).toBe('SHIFT_NOT_FOUND');
    expect(await codeOf(buildPreview(makeSupabase(), CTX, 'delete_shift', { shift_id: 's-x', notify: true }))).toBe(
      'SHIFT_NOT_FOUND',
    );
  });

  it('gives INVALID_ARGUMENTS when no field changes', async () => {
    const args = { shift_id: 's-1', notify: true };
    expect(await codeOf(buildPreview(makeSupabase(), CTX, 'update_shift', args))).toBe('INVALID_ARGUMENTS');
  });

  it('gives INVALID_ARGUMENTS for a bad time', async () => {
    const args = { shift_id: 's-1', start: 'tomorrow', notify: true };
    expect(await codeOf(buildPreview(makeSupabase(), CTX, 'update_shift', args))).toBe('INVALID_ARGUMENTS');
  });

  it('gives INVALID_ARGUMENTS when end is not after start', async () => {
    const args = { shift_id: 's-1', end: '2026-12-01T16:00', notify: true }; // 22:00Z is 16:00 Chicago
    expect(await codeOf(buildPreview(makeSupabase(), CTX, 'update_shift', args))).toBe('INVALID_ARGUMENTS');
  });

  it('gives INVALID_ARGUMENTS when notify is missing', async () => {
    const args = { shift_id: 's-1', start: '2026-12-01T15:00' };
    expect(await codeOf(buildPreview(makeSupabase(), CTX, 'update_shift', args))).toBe('INVALID_ARGUMENTS');
  });

  it('gives EMPLOYEE_NOT_FOUND for an inactive or unknown employee', async () => {
    for (const id of ['e-old', 'e-none']) {
      const args = { shift_id: 's-1', employee_id: id, notify: true };
      expect(await codeOf(buildPreview(makeSupabase(), CTX, 'update_shift', args))).toBe('EMPLOYEE_NOT_FOUND');
    }
  });

  it('gives SERIES_PARENT for a delete of a parent with children', async () => {
    state.rows.shifts.push(shift('s-child', { recurrence_parent_id: 's-1', start_time: '2026-12-08T22:00:00+00:00', end_time: '2026-12-09T04:00:00+00:00' }));
    const args = { shift_id: 's-1', notify: true };
    expect(await codeOf(buildPreview(makeSupabase(), CTX, 'delete_shift', args))).toBe('SERIES_PARENT');
  });
});

describe('buildPreview update_shift', () => {
  it('gives a token that passes checkPreviewToken for the same args', async () => {
    const args = { shift_id: 's-1', employee_id: 'e-ben', start: '2026-12-01T15:00', notify: true, preview: true };
    const out = await buildPreview(makeSupabase(), CTX, 'update_shift', args);
    const input = previewTokenInputFor(RID, 'update_shift', args, '2026-11-27T10:00:00.654321+00:00');
    expect(await checkPreviewToken(out.preview_token, input)).toBe('ok');
    const changed = previewTokenInputFor(RID, 'update_shift', { ...args, start: '2026-12-01T14:00' }, input.updatedAt);
    expect(await checkPreviewToken(out.preview_token, changed)).toBe('mismatch');
  });

  it('shows before and after, the recipients, and the hidden labor', async () => {
    const args = { shift_id: 's-1', employee_id: 'e-ben', start: '2026-12-01T15:00', notify: true };
    const out = await buildPreview(makeSupabase(), CTX, 'update_shift', args);
    expect(out.action).toBe('update_shift');
    expect(out.preview).toBe(true);
    expect(out.published).toBe(true);
    expect(out.tz).toBe(TZ);
    expect(out.before?.employee).toEqual({ id: 'e-ana', name: 'Ana' });
    expect(out.after?.employee).toEqual({ id: 'e-ben', name: 'Ben' });
    expect(out.after?.start.utc).toBe('2026-12-01T21:00:00.000Z');
    expect(out.after?.break).toBe(30);
    expect(out.notifications.will_notify).toEqual([
      { id: 'e-ana', name: 'Ana', role: 'removed' },
      { id: 'e-ben', name: 'Ben', role: 'assigned' },
    ]);
    expect(out.labor).toEqual({ hidden: true, reason: 'needs view:pay_rates' });
  });

  it('marks a new short rest conflict and an open trade', async () => {
    state.rows.shifts.push(
      shift('s-ben', {
        employee_id: 'e-ben',
        start_time: '2026-12-01T12:00:00+00:00',
        end_time: '2026-12-01T18:00:00+00:00',
      }),
    );
    state.rows.shift_trades.push({ id: 't-1', restaurant_id: RID, offered_shift_id: 's-1', status: 'open' });
    const args = { shift_id: 's-1', employee_id: 'e-ben', notify: false };
    const out = await buildPreview(makeSupabase(), CTX, 'update_shift', args);
    expect(out.notifications.will_notify).toEqual([]);
    const types = out.conflicts.map((c) => [c.type, c.new]);
    expect(types).toContainEqual(['short_rest', true]);
    expect(types).toContainEqual(['open_trade', true]);
  });

  it('calls each conflict RPC with the after times', async () => {
    const args = { shift_id: 's-1', start: '2026-12-01T15:00', notify: true };
    await buildPreview(makeSupabase(), CTX, 'update_shift', args);
    const timeOff = state.rpcCalls.filter((c) => c.name === 'check_timeoff_conflict');
    expect(timeOff.map((c) => c.args.p_start_time)).toContain('2026-12-01T21:00:00.000Z');
    expect(state.rpcCalls.filter((c) => c.name === 'check_availability_conflict')[0].args.p_restaurant_id).toBe(RID);
  });
});

describe('buildPreview labor', () => {
  it('gives the labor change of the day when both gates pass', async () => {
    state.caps = { 'view:pay_rates': true, 'view:pos_sales': true };
    state.rows.staffing_settings = [{ restaurant_id: RID, lookback_weeks: 4, target_labor_pct: 25 }];
    const args = { shift_id: 's-1', end: '2026-12-01T23:00', notify: true };
    const out = await buildPreview(makeSupabase(), CTX, 'update_shift', args);
    expect(Array.isArray(out.labor)).toBe(true);
    expect((out.labor as { date: string; target_pct: number }[])[0]).toMatchObject({
      date: '2026-12-01',
      target_pct: 25,
    });
    expect(state.rpcCalls.filter((c) => c.name === 'get_hourly_sales_pattern')).toHaveLength(1);
  });

  it('hides the labor without view:pos_sales', async () => {
    state.caps = { 'view:pay_rates': true, 'view:pos_sales': false };
    const out = await buildPreview(makeSupabase(), CTX, 'update_shift', { shift_id: 's-1', break: 15, notify: true });
    expect(out.labor).toEqual({ hidden: true, reason: 'needs view:pos_sales' });
  });
});

describe('buildPreview delete_shift', () => {
  it('gives no after side and a token for the same args', async () => {
    const args = { shift_id: 's-1', notify: true };
    const out = await buildPreview(makeSupabase(), CTX, 'delete_shift', args);
    expect(out.after).toBeNull();
    expect(out.notifications.will_notify).toEqual([{ id: 'e-ana', name: 'Ana', role: 'removed' }]);
    const input = previewTokenInputFor(RID, 'delete_shift', args, '2026-11-27T10:00:00.654321+00:00');
    expect(await checkPreviewToken(out.preview_token, input)).toBe('ok');
  });
});
