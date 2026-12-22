import { describe, it, expect, beforeEach } from 'vitest';

import {
  buildPreview,
  confirmShiftWrite,
  loadShiftForWrite,
  previewTokenInputFor,
  ShiftWriteError,
  SHIFT_WRITE_COLUMNS,
  simulateScheduleChange,
  runScheduleWriteTool,
} from '../../supabase/functions/_shared/mcpScheduleWriteTools';
import { checkPreviewToken, createdShiftId } from '../../supabase/functions/_shared/mcpScheduleWritePreview';

type Row = Record<string, unknown>;

interface FakeState {
  rows: Record<string, Row[]>;
  caps: Record<string, boolean>;
  rpcCalls: { name: string; args: Row }[];
  rpcData: Record<string, unknown>;
  selects: { table: string; columns: string; eqs: [string, unknown][] }[];
  mutations: { table: string; kind: 'update' | 'delete' | 'insert'; values: Row | null; eqs: [string, unknown][] }[];
  /** An error that the next insert gives, for example a `23505`. */
  insertError: { code: string; message: string } | null;
  invokes: { name: string; body: unknown }[];
  invokeResult: () => Promise<{ data: unknown; error: unknown }>;
  /** The updated_at that the fake BEFORE UPDATE trigger writes. */
  nextUpdatedAt: string;
}

const state: FakeState = {
  rows: {},
  caps: {},
  rpcCalls: [],
  rpcData: {},
  selects: [],
  mutations: [],
  invokes: [],
  insertError: null,
  invokeResult: async () => ({ data: null, error: null }),
  nextUpdatedAt: '',
};

/** A fake Supabase client. It applies eq, neq, in, gte, lte, and limit to in-memory rows. */
/**
 * The rules of the SQL function `mcp_create_draft_shift`: the copy check of a
 * not-cancelled shift, then the INSERT. A `shifts_pkey` 23505 gives "duplicate".
 */
function fakeCreateDraft(args: Row) {
  const all = state.rows.shifts ?? [];
  const same = (a: unknown, b: unknown) => Date.parse(String(a)) === Date.parse(String(b));
  const copy = all.find(
    (r) =>
      r.restaurant_id === args.p_restaurant_id &&
      r.employee_id === args.p_employee_id &&
      same(r.start_time, args.p_start) &&
      same(r.end_time, args.p_end) &&
      r.status !== 'cancelled',
  );
  if (copy) return { data: { status: 'duplicate', shift_id: copy.id }, error: null };
  const values: Row = {
    id: args.p_id,
    restaurant_id: args.p_restaurant_id,
    employee_id: args.p_employee_id,
    start_time: args.p_start,
    end_time: args.p_end,
    break_duration: args.p_break_duration,
    position: args.p_position,
    notes: args.p_notes,
    is_published: false,
    locked: false,
    source: 'manual',
    status: 'scheduled',
  };
  state.mutations.push({ table: 'shifts', kind: 'insert', values, eqs: [] });
  if (state.insertError || all.some((r) => r.id === args.p_id)) {
    return { data: { status: 'duplicate', shift_id: args.p_id }, error: null };
  }
  state.rows.shifts = [...all, { ...values, updated_at: state.nextUpdatedAt }];
  return { data: { status: 'created', shift_id: args.p_id }, error: null };
}

function makeSupabase() {
  return {
    functions: {
      invoke: async (name: string, opts: { body: unknown }) => {
        state.invokes.push({ name, body: opts.body });
        return state.invokeResult();
      },
    },
    rpc: async (name: string, args: Row) => {
      state.rpcCalls.push({ name, args });
      if (name === 'user_has_capability') {
        return { data: state.caps[String(args.p_capability)] ?? false, error: null };
      }
      if (name === 'mcp_create_draft_shift') return fakeCreateDraft(args);
      return { data: state.rpcData[name] ?? [], error: null };
    },
    from: (table: string) => {
      const filters: ((r: Row) => boolean)[] = [];
      const call = { table, columns: '', eqs: [] as [string, unknown][] };
      state.selects.push(call);
      let max = Infinity;
      let mutation: FakeState['mutations'][number] | null = null;
      const result = () => {
        const all = state.rows[table] ?? [];
        const hit = all.filter((r) => filters.every((f) => f(r))).slice(0, max);
        if (!mutation) return { data: hit, error: null };
        state.mutations.push({ ...mutation, eqs: call.eqs });
        if (mutation.kind === 'insert') {
          if (state.insertError) return { data: null, error: state.insertError };
          const added = { ...mutation.values, updated_at: state.nextUpdatedAt };
          state.rows[table] = [...all, added];
          return { data: [{ ...added }], error: null };
        }
        if (mutation.kind === 'delete') {
          state.rows[table] = all.filter((r) => !hit.includes(r));
          return { data: hit.map((r) => ({ ...r })), error: null };
        }
        for (const r of hit) Object.assign(r, mutation.values, { updated_at: state.nextUpdatedAt });
        return { data: hit.map((r) => ({ ...r })), error: null };
      };
      const chain: Record<string, unknown> = {
        update: (v: Row) => ((mutation = { table, kind: 'update', values: v, eqs: [] }), chain),
        delete: () => ((mutation = { table, kind: 'delete', values: null, eqs: [] }), chain),
        insert: (v: Row) => ((mutation = { table, kind: 'insert', values: v, eqs: [] }), chain),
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
  state.mutations = [];
  state.invokes = [];
  state.insertError = null;
  state.invokeResult = async () => ({ data: { sent: 1, failed: 0 }, error: null });
  state.nextUpdatedAt = '2026-11-28T15:00:01.111111+00:00';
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

  it('accepts break 0 and refuses break -1', async () => {
    const zero = await buildPreview(makeSupabase(), CTX, 'update_shift', { shift_id: 's-1', break: 0, notify: true });
    expect(zero.after?.break).toBe(0);
    const args = { shift_id: 's-1', break: -1, notify: true };
    expect(await codeOf(buildPreview(makeSupabase(), CTX, 'update_shift', args))).toBe('INVALID_ARGUMENTS');
    expect(state.mutations).toEqual([]);
  });

  it('gives INVALID_ARGUMENTS for a shift_id that the database refuses as a UUID', async () => {
    const client = makeSupabase();
    const from = client.from;
    client.from = (table: string) => {
      const chain = from(table) as Record<string, unknown>;
      if (table !== 'shifts') return chain;
      const bad = { data: null, error: { code: '22P02', message: 'invalid input syntax for type uuid: "not-a-uuid"' } };
      chain.maybeSingle = async () => bad;
      return chain;
    };
    const args = { shift_id: 'not-a-uuid', break: 10, notify: true };
    expect(await codeOf(buildPreview(client, CTX, 'update_shift', args))).toBe('INVALID_ARGUMENTS');
  });

  it('gives INVALID_ARGUMENTS for a null or blank position, because shifts.position is NOT NULL', async () => {
    for (const position of [null, '', '  ']) {
      const args = { shift_id: 's-1', position, notify: true };
      expect(await codeOf(buildPreview(makeSupabase(), CTX, 'update_shift', args))).toBe('INVALID_ARGUMENTS');
    }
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
    const input = previewTokenInputFor(CTX, 'update_shift', args, '2026-11-27T10:00:00.654321+00:00');
    expect(await checkPreviewToken(out.preview_token, input)).toBe('ok');
    const changed = previewTokenInputFor(CTX, 'update_shift', { ...args, start: '2026-12-01T14:00' }, input.updatedAt);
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

  it('gives no labor change for a delete or an update of a cancelled shift', async () => {
    state.caps = { 'view:pay_rates': true, 'view:pos_sales': true };
    state.rows.staffing_settings = [{ restaurant_id: RID, lookback_weeks: 4, target_labor_pct: 25 }];
    state.rows.employees_secure[0] = employee('e-ana', 'Ana', { compensation_type: 'hourly', hourly_rate: 2000 });
    state.rows.shifts[0] = shift('s-1', { status: 'cancelled' });
    const live = await buildPreview(makeSupabase(), CTX, 'delete_shift', { shift_id: 's-1', notify: true });
    const update = await buildPreview(makeSupabase(), CTX, 'update_shift', { shift_id: 's-1', break: 0, notify: true });
    const simulated = await simulateScheduleChange(makeSupabase(), CTX, {
      changes: [{ action: 'delete', shift_id: 's-1' }],
    });
    for (const out of [live, update, simulated]) {
      const days = out.labor as { before: { cost: number }; after: { cost: number } }[];
      expect(Array.isArray(days)).toBe(true);
      for (const d of days) expect(d.after.cost).toBe(d.before.cost);
    }
  });

  it('gives a labor saving for a delete of a scheduled hourly shift', async () => {
    state.caps = { 'view:pay_rates': true, 'view:pos_sales': true };
    state.rows.staffing_settings = [{ restaurant_id: RID, lookback_weeks: 4, target_labor_pct: 25 }];
    state.rows.employees_secure[0] = employee('e-ana', 'Ana', { compensation_type: 'hourly', hourly_rate: 2000 });
    const out = await buildPreview(makeSupabase(), CTX, 'delete_shift', { shift_id: 's-1', notify: true });
    const days = out.labor as { before: { cost: number }; after: { cost: number } }[];
    expect(days.some((d) => d.after.cost < d.before.cost)).toBe(true);
  });

  it('hides the labor without view:pos_sales', async () => {
    state.caps = { 'view:pay_rates': true, 'view:pos_sales': false };
    const out = await buildPreview(makeSupabase(), CTX, 'update_shift', { shift_id: 's-1', break: 15, notify: true });
    expect(out.labor).toEqual({ hidden: true, reason: 'needs view:pos_sales' });
  });
});

describe('buildPreview capped read', () => {
  it('fails the preview when a shift read hits the page cap', async () => {
    const client = makeSupabase();
    const from = client.from;
    let n = 0;
    client.from = (table: string) => {
      const chain = from(table) as Record<string, unknown>;
      if (table !== 'shifts') return chain;
      chain.or = () => chain;
      // Every page is full, so the keyset loop runs to its cap.
      chain.range = (lo: number, hi: number) => ({
        then: (res: (v: unknown) => unknown) => {
          const rows = Array.from({ length: hi - lo + 1 }, () => {
            n += 1;
            const at = new Date(Date.parse('2026-11-25T00:00:00Z') + n * 1000).toISOString();
            return shift(`s-cap-${n}`, { start_time: at, end_time: at });
          });
          return Promise.resolve({ data: rows, error: null }).then(res);
        },
      });
      return chain;
    };
    const args = { shift_id: 's-1', break: 10, notify: true };
    await expect(buildPreview(client, CTX, 'update_shift', args)).rejects.toThrow('Too many shifts');
  });
});

describe('buildPreview delete_shift', () => {
  it('gives no after side and a token for the same args', async () => {
    const args = { shift_id: 's-1', notify: true };
    const out = await buildPreview(makeSupabase(), CTX, 'delete_shift', args);
    expect(out.after).toBeNull();
    expect(out.notifications.will_notify).toEqual([{ id: 'e-ana', name: 'Ana', role: 'removed' }]);
    const input = previewTokenInputFor(CTX, 'delete_shift', args, '2026-11-27T10:00:00.654321+00:00');
    expect(await checkPreviewToken(out.preview_token, input)).toBe('ok');
  });
});

describe('confirmShiftWrite', () => {
  const T0 = '2026-11-27T10:00:00.654321+00:00';
  const T1 = '2026-11-28T15:00:01.111111+00:00';
  const updateArgs = { shift_id: 's-1', employee_id: 'e-ben', notify: true };

  async function confirmWith(tool: 'update_shift' | 'delete_shift', args: Row) {
    const p = await buildPreview(makeSupabase(), CTX, tool, args);
    state.selects = [];
    return { ...args, confirmed: true, preview_token: p.preview_token };
  }

  function logRow(id: string, over: Row): Row {
    return { id, restaurant_id: RID, shift_id: 's-1', change_type: 'updated', changed_at: T1, before_data: {}, ...over };
  }

  const shiftMutations = () => state.mutations.filter((m) => m.table === 'shifts');

  it('gives PREVIEW_REQUIRED for confirmed true with no token', async () => {
    const code = await codeOf(confirmShiftWrite(makeSupabase(), CTX, 'update_shift', { ...updateArgs, confirmed: true }));
    expect(code).toBe('PREVIEW_REQUIRED');
    expect(shiftMutations()).toHaveLength(0);
  });

  it('gives PREVIEW_MISMATCH for args that differ from the token, with no update', async () => {
    const args = await confirmWith('update_shift', updateArgs);
    const code = await codeOf(confirmShiftWrite(makeSupabase(), CTX, 'update_shift', { ...args, employee_id: 'e-ana' }));
    expect(code).toBe('PREVIEW_MISMATCH');
    expect(shiftMutations()).toHaveLength(0);
    expect(state.invokes).toHaveLength(0);
  });

  it('gives PREVIEW_MISMATCH with no update when the restaurant time zone changes after the preview', async () => {
    const args = await confirmWith('update_shift', updateArgs);
    const code = await codeOf(confirmShiftWrite(makeSupabase(), { ...CTX, tz: 'America/Denver' }, 'update_shift', args));
    expect(code).toBe('PREVIEW_MISMATCH');
    expect(shiftMutations()).toHaveLength(0);
    expect(state.invokes).toHaveLength(0);
  });

  it('gives PREVIEW_MISMATCH for a bad token', async () => {
    const code = await codeOf(
      confirmShiftWrite(makeSupabase(), CTX, 'update_shift', { ...updateArgs, confirmed: true, preview_token: 'x.y' }),
    );
    expect(code).toBe('PREVIEW_MISMATCH');
    expect(shiftMutations()).toHaveLength(0);
  });

  it('runs a CAS update on id, restaurant_id, and the raw token updated_at', async () => {
    const args = await confirmWith('update_shift', updateArgs);
    await confirmShiftWrite(makeSupabase(), CTX, 'update_shift', args);
    const [m] = shiftMutations();
    expect(m.kind).toBe('update');
    expect(m.values).toEqual({ employee_id: 'e-ben' });
    expect(m.eqs).toEqual(expect.arrayContaining([['id', 's-1'], ['restaurant_id', RID], ['updated_at', T0]]));
  });

  it('gives STALE_PREVIEW for a newer updated_at before the write, with no invoke', async () => {
    const args = await confirmWith('update_shift', updateArgs);
    state.rows.shifts[0].updated_at = '2026-11-28T14:00:00.000001+00:00';
    const code = await codeOf(confirmShiftWrite(makeSupabase(), CTX, 'update_shift', args));
    expect(code).toBe('STALE_PREVIEW');
    expect(shiftMutations()).toHaveLength(0);
    expect(state.invokes).toHaveLength(0);
  });

  it('gives STALE_PREVIEW, not INVALID_ARGUMENTS, when a newer row makes the change args bad', async () => {
    const args = await confirmWith('update_shift', { shift_id: 's-1', start: '2026-12-01T15:00', notify: true });
    // Another editor moves the end before the new start.
    state.rows.shifts[0].end_time = '2026-12-01T20:00:00+00:00';
    state.rows.shifts[0].updated_at = '2026-11-28T14:00:00.000001+00:00';
    const code = await codeOf(confirmShiftWrite(makeSupabase(), CTX, 'update_shift', args));
    expect(code).toBe('STALE_PREVIEW');
    expect(shiftMutations()).toHaveLength(0);
  });

  it('gives SHIFT_NOT_FOUND for zero rows and no row', async () => {
    const args = await confirmWith('delete_shift', { shift_id: 's-1', notify: true });
    state.rows.shifts = state.rows.shifts.filter((r) => r.id !== 's-1');
    const code = await codeOf(confirmShiftWrite(makeSupabase(), CTX, 'delete_shift', args));
    expect(code).toBe('SHIFT_NOT_FOUND');
    expect(state.invokes).toHaveLength(0);
  });

  it('gives EMPLOYEE_NOT_FOUND when the employee is no longer active', async () => {
    const args = await confirmWith('update_shift', updateArgs);
    state.rows.employees_secure[1].is_active = false;
    const code = await codeOf(confirmShiftWrite(makeSupabase(), CTX, 'update_shift', args));
    expect(code).toBe('EMPLOYEE_NOT_FOUND');
    expect(shiftMutations()).toHaveLength(0);
  });

  it('calls invoke 1 time with the change log row found by changed_at for a published update', async () => {
    const args = await confirmWith('update_shift', updateArgs);
    state.rows.schedule_change_logs = [
      logRow('log-old', { changed_at: '2026-11-28T14:59:00+00:00' }),
      logRow('log-mine', {}),
      logRow('log-other-shift', { shift_id: 's-2' }),
    ];
    const result = await confirmShiftWrite(makeSupabase(), CTX, 'update_shift', args);
    expect(state.invokes).toEqual([{ name: 'notify-shift-changed', body: { changeLogId: 'log-mine' } }]);
    const look = state.selects.find((s) => s.table === 'schedule_change_logs')!;
    expect(look.eqs).toEqual(
      expect.arrayContaining([['restaurant_id', RID], ['shift_id', 's-1'], ['change_type', 'updated'], ['changed_at', T1]]),
    );
    expect(result.changed).toBe(true);
    expect(result.notification.status).toBe('sent');
    expect(result.notification.notified.map((n) => n.name).sort()).toEqual(['Ana', 'Ben']);
  });

  it('still calls invoke when the name read fails after the write', async () => {
    const args = await confirmWith('update_shift', updateArgs);
    state.rows.schedule_change_logs = [logRow('log-mine', {})];
    const client = makeSupabase();
    const from = client.from;
    client.from = (table: string) => {
      const chain = from(table) as Record<string, unknown>;
      const written = state.mutations.some((m) => m.table === 'shifts');
      if (table === 'employees_secure' && written) {
        chain.then = (_res: unknown, rej: (e: unknown) => unknown) => Promise.reject(new Error('names down')).catch(rej);
      }
      return chain;
    };
    const result = await confirmShiftWrite(client, CTX, 'update_shift', args);
    expect(state.invokes).toEqual([{ name: 'notify-shift-changed', body: { changeLogId: 'log-mine' } }]);
    expect(result.notification.status).toBe('sent');
    expect(result.notification.notified.map((n) => n.name)).toEqual([null, null]);
  });

  it('calls invoke 0 times for a draft update', async () => {
    state.rows.shifts[0].is_published = false;
    const args = await confirmWith('update_shift', updateArgs);
    const result = await confirmShiftWrite(makeSupabase(), CTX, 'update_shift', args);
    expect(state.invokes).toHaveLength(0);
    expect(result.changed).toBe(true);
    expect(result.notification).toEqual({ status: 'none_needed', notified: [] });
  });

  it('calls invoke 0 times for notify false', async () => {
    const args = await confirmWith('update_shift', { ...updateArgs, notify: false });
    const result = await confirmShiftWrite(makeSupabase(), CTX, 'update_shift', args);
    expect(state.invokes).toHaveLength(0);
    expect(result.notification).toEqual({ status: 'not_requested', notified: [] });
  });

  it('sends the detach columns for a recurring shift', async () => {
    state.rows.shifts[0].recurrence_parent_id = 's-parent';
    state.rows.shifts[0].is_recurring = true;
    const args = await confirmWith('update_shift', { shift_id: 's-1', position: 'Host', notify: false });
    await confirmShiftWrite(makeSupabase(), CTX, 'update_shift', args);
    expect(shiftMutations()[0].values).toEqual({
      position: 'Host',
      recurrence_parent_id: null,
      is_recurring: false,
      recurrence_pattern: null,
    });
  });

  it('gives notification status failed for an invoke error, and the shift still changed', async () => {
    const args = await confirmWith('update_shift', updateArgs);
    state.rows.schedule_change_logs = [logRow('log-mine', {})];
    state.invokeResult = async () => ({
      data: null,
      error: { name: 'FunctionsHttpError', message: 'x', context: new Response('{"error":"boom"}', { status: 502 }) },
    });
    const result = await confirmShiftWrite(makeSupabase(), CTX, 'update_shift', args);
    expect(state.invokes).toHaveLength(1);
    expect(result.changed).toBe(true);
    expect(result.notification.status).toBe('failed');
    expect(result.notification.notified.map((n) => n.name).sort()).toEqual(['Ana', 'Ben']);
  });

  it('gives partial with a note for a 502 that reached one of two employees', async () => {
    const args = await confirmWith('update_shift', updateArgs);
    state.rows.schedule_change_logs = [logRow('log-mine', {})];
    state.invokeResult = async () => ({
      data: null,
      error: { name: 'FunctionsHttpError', message: 'x', context: new Response('{"sent":1,"failed":1}', { status: 502 }) },
    });
    const result = await confirmShiftWrite(makeSupabase(), CTX, 'update_shift', args);
    expect(result.notification.status).toBe('partial');
    expect(result.notification.notified.map((n) => n.name).sort()).toEqual(['Ana', 'Ben']);
    expect(result.notification.note).toContain('does not show who got the message');
  });

  it('gives no_channel with a note when the notifier reached nobody for lack of a channel', async () => {
    const args = await confirmWith('update_shift', updateArgs);
    state.rows.schedule_change_logs = [logRow('log-mine', {})];
    state.invokeResult = async () => ({ data: { sent: 0, failed: 0, noChannel: 2, nothingToSend: true }, error: null });
    const result = await confirmShiftWrite(makeSupabase(), CTX, 'update_shift', args);
    expect(result.notification.status).toBe('no_channel');
    expect(result.notification.note).toContain('Tell them directly');
  });

  it('gives notification status failed for a thrown invoke', async () => {
    const args = await confirmWith('update_shift', updateArgs);
    state.rows.schedule_change_logs = [logRow('log-mine', {})];
    state.invokeResult = async () => {
      throw new Error('network');
    };
    const result = await confirmShiftWrite(makeSupabase(), CTX, 'update_shift', args);
    expect(result.changed).toBe(true);
    expect(result.notification.status).toBe('failed');
  });

  it('deletes with the CAS and the select of id, employee_id, is_published, then notifies by before_data', async () => {
    const args = await confirmWith('delete_shift', { shift_id: 's-1', notify: true });
    state.rows.schedule_change_logs = [
      logRow('log-older', { change_type: 'deleted', before_data: { updated_at: '2026-11-26T10:00:00+00:00' } }),
      logRow('log-mine', { change_type: 'deleted', before_data: { updated_at: '2026-11-27T10:00:00.654321Z' } }),
    ];
    const result = await confirmShiftWrite(makeSupabase(), CTX, 'delete_shift', args);
    const [m] = shiftMutations();
    expect(m.kind).toBe('delete');
    expect(m.eqs).toEqual(expect.arrayContaining([['id', 's-1'], ['restaurant_id', RID], ['updated_at', T0]]));
    const del = state.selects.find((s) => s.table === 'shifts' && s.columns === 'id, employee_id, is_published');
    expect(del).toBeDefined();
    expect(state.invokes).toEqual([{ name: 'notify-shift-changed', body: { changeLogId: 'log-mine' } }]);
    expect(result.changed).toBe(true);
    expect(result.notification.notified.map((n) => n.name)).toEqual(['Ana']);
  });
});

describe('create_shift', () => {
  const createArgs = {
    employee_id: 'e-ben',
    start: '2026-12-03T22:00:00Z',
    end: '2026-12-04T03:00:00Z',
    position: 'Host',
    notify: true,
  };
  const inserts = () => state.mutations.filter((m) => m.table === 'shifts' && m.kind === 'insert');

  async function confirmCreate(args: Row = createArgs) {
    const p = await buildPreview(makeSupabase(), CTX, 'create_shift', args);
    state.selects = [];
    return { args: { ...args, confirmed: true, preview_token: p.preview_token }, preview: p };
  }

  it('marks a weekly warning as new only when the create crosses the cap', async () => {
    const day = (d: number, hours: number) =>
      shift(`s-ben-${d}`, {
        employee_id: 'e-ben',
        start_time: `2026-11-${d}T06:00:00+00:00`,
        end_time: new Date(Date.parse(`2026-11-${d}T06:00:00Z`) + hours * 3_600_000).toISOString(),
        break_duration: 0,
      });
    const weekly = async () => {
      const out = await buildPreview(makeSupabase(), CTX, 'create_shift', createArgs);
      return out.conflicts.find((c) => c.type === 'max_weekly_hours');
    };
    // 3 shifts of 12h: 36h, plus the 5h create gives 41h. The warning is new.
    state.rows.shifts.push(day(30, 12));
    state.rows.shifts.push(shift('s-ben-1', { ...day(30, 12), id: 's-ben-1', start_time: '2026-12-01T06:00:00+00:00', end_time: '2026-12-01T18:00:00+00:00' }));
    state.rows.shifts.push(shift('s-ben-2', { ...day(30, 12), id: 's-ben-2', start_time: '2026-12-02T06:00:00+00:00', end_time: '2026-12-02T18:00:00+00:00' }));
    expect((await weekly())?.new).toBe(true);
    // A fourth shift of 6h: 42h before the create. The warning is not new.
    state.rows.shifts.push(shift('s-ben-3', { ...day(30, 6), id: 's-ben-3', start_time: '2026-12-03T06:00:00+00:00', end_time: '2026-12-03T12:00:00+00:00' }));
    expect((await weekly())?.new).toBe(false);
  });

  it('previews a draft with no before side, the new id, and nobody to notify', async () => {
    const p = await buildPreview(makeSupabase(), CTX, 'create_shift', createArgs);
    expect(p.action).toBe('create_shift');
    expect(p.before).toBeNull();
    expect(p.after?.employee.name).toBe('Ben');
    expect(p.after?.position).toBe('Host');
    expect(p.published).toBe(false);
    expect(p.shift_id).toBe(createdShiftId(p.preview_token));
    expect(p.notifications.will_notify).toEqual([]);
    expect(p.notifications.note).toMatch(/draft/i);
    expect(p.notifications.note).toMatch(/nobody/i);
    expect(inserts()).toHaveLength(0);
  });

  it('gives INVALID_ARGUMENTS without a required field', async () => {
    for (const key of ['employee_id', 'start', 'end', 'position']) {
      const args: Row = { ...createArgs };
      delete args[key];
      expect(await codeOf(buildPreview(makeSupabase(), CTX, 'create_shift', args))).toBe('INVALID_ARGUMENTS');
    }
  });

  it('gives EMPLOYEE_NOT_FOUND for an inactive employee', async () => {
    const args = { ...createArgs, employee_id: 'e-old' };
    expect(await codeOf(buildPreview(makeSupabase(), CTX, 'create_shift', args))).toBe('EMPLOYEE_NOT_FOUND');
  });

  it('inserts with the explicit id from the token and both publish flags false', async () => {
    const { args, preview } = await confirmCreate();
    const result = await confirmShiftWrite(makeSupabase(), CTX, 'create_shift', args);
    const [m] = inserts();
    expect(m.values).toMatchObject({
      id: createdShiftId(preview.preview_token),
      restaurant_id: RID,
      employee_id: 'e-ben',
      position: 'Host',
      is_published: false,
      locked: false,
      source: 'manual',
      status: 'scheduled',
    });
    expect(Date.parse(String(m.values?.start_time))).toBe(Date.parse('2026-12-03T22:00:00Z'));
    expect(result).toEqual({
      action: 'create_shift',
      changed: true,
      shift_id: createdShiftId(preview.preview_token),
      notification: { status: 'none_needed', notified: [] },
    });
    expect(state.invokes).toHaveLength(0);
  });

  it('creates through mcp_create_draft_shift with the token id and the resolved times', async () => {
    const { args, preview } = await confirmCreate();
    await confirmShiftWrite(makeSupabase(), CTX, 'create_shift', args);
    const calls = state.rpcCalls.filter((c) => c.name === 'mcp_create_draft_shift');
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toMatchObject({
      p_id: createdShiftId(preview.preview_token),
      p_restaurant_id: RID,
      p_employee_id: 'e-ben',
      p_position: 'Host',
    });
    expect(Date.parse(String(calls[0].args.p_end))).toBe(Date.parse('2026-12-04T03:00:00Z'));
  });

  it('gives DUPLICATE_SHIFT to the second of two confirms from two previews (one transaction)', async () => {
    const a = await confirmCreate();
    const b = await confirmCreate();
    expect(a.preview.shift_id).not.toBe(b.preview.shift_id);
    await confirmShiftWrite(makeSupabase(), CTX, 'create_shift', a.args);
    const code = await codeOf(confirmShiftWrite(makeSupabase(), CTX, 'create_shift', b.args));
    expect(code).toBe('DUPLICATE_SHIFT');
    expect(state.rows.shifts.filter((r) => r.employee_id === 'e-ben' && r.status !== 'cancelled' && r.position === 'Host')).toHaveLength(1);
  });

  it('gives DUPLICATE_SHIFT and the existing row for a 23505 on the insert', async () => {
    const { args, preview } = await confirmCreate();
    const id = createdShiftId(preview.preview_token);
    state.rows.shifts.push(
      shift(id, { employee_id: 'e-ben', start_time: '2026-12-09T22:00:00+00:00', end_time: '2026-12-10T03:00:00+00:00' }),
    );
    state.insertError = { code: '23505', message: 'duplicate key value violates unique constraint "shifts_pkey"' };
    let err: unknown;
    try {
      await confirmShiftWrite(makeSupabase(), CTX, 'create_shift', args);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ShiftWriteError);
    expect((err as ShiftWriteError).code).toBe('DUPLICATE_SHIFT');
    expect((err as ShiftWriteError).shift?.id).toBe(id);
    expect(inserts()).toHaveLength(1);
  });

  it('gives DUPLICATE_SHIFT with 0 insert calls for a copy that the read check finds', async () => {
    const { args } = await confirmCreate();
    state.rows.shifts.push(
      shift('s-copy', { employee_id: 'e-ben', start_time: '2026-12-03T22:00:00.000Z', end_time: '2026-12-04T03:00:00.000Z' }),
    );
    let err: unknown;
    try {
      await confirmShiftWrite(makeSupabase(), CTX, 'create_shift', args);
    } catch (e) {
      err = e;
    }
    expect((err as ShiftWriteError).code).toBe('DUPLICATE_SHIFT');
    expect((err as ShiftWriteError).shift?.id).toBe('s-copy');
    expect(inserts()).toHaveLength(0);
  });

  it('ignores a cancelled copy in the read check', async () => {
    const { args } = await confirmCreate();
    state.rows.shifts.push(
      shift('s-gone', {
        employee_id: 'e-ben',
        start_time: '2026-12-03T22:00:00.000Z',
        end_time: '2026-12-04T03:00:00.000Z',
        status: 'cancelled',
      }),
    );
    await confirmShiftWrite(makeSupabase(), CTX, 'create_shift', args);
    expect(inserts()).toHaveLength(1);
  });

  it('gives a new id for each preview of the same args (D8)', async () => {
    const a = await buildPreview(makeSupabase(), CTX, 'create_shift', createArgs);
    const b = await buildPreview(makeSupabase(), CTX, 'create_shift', createArgs);
    expect(a.shift_id).not.toBe(b.shift_id);
  });

  it('inserts a new shift with a new id after the first one is cancelled', async () => {
    const first = await confirmCreate();
    await confirmShiftWrite(makeSupabase(), CTX, 'create_shift', first.args);
    const firstId = createdShiftId(first.preview.preview_token);
    const row = state.rows.shifts.find((r) => r.id === firstId);
    expect(row).toBeDefined();
    row!.status = 'cancelled';
    const second = await confirmCreate();
    const result = await confirmShiftWrite(makeSupabase(), CTX, 'create_shift', second.args);
    expect(result.changed).toBe(true);
    expect(result.shift_id).not.toBe(firstId);
    expect(inserts()).toHaveLength(2);
    expect(inserts()[1].values?.id).toBe(result.shift_id);
  });

  it('gives PREVIEW_MISMATCH for an update token sent to create_shift', async () => {
    const upd = await buildPreview(makeSupabase(), CTX, 'update_shift', { shift_id: 's-1', position: 'Host', notify: false });
    const code = await codeOf(
      confirmShiftWrite(makeSupabase(), CTX, 'create_shift', { ...createArgs, confirmed: true, preview_token: upd.preview_token }),
    );
    expect(code).toBe('PREVIEW_MISMATCH');
    expect(inserts()).toHaveLength(0);
  });

  it('gives PREVIEW_MISMATCH when the restaurant time zone changes after the preview', async () => {
    const { args } = await confirmCreate({ ...createArgs, start: '2026-12-03T16:00', end: '2026-12-03T21:00' });
    const code = await codeOf(confirmShiftWrite(makeSupabase(), { ...CTX, tz: 'America/New_York' }, 'create_shift', args));
    expect(code).toBe('PREVIEW_MISMATCH');
    expect(inserts()).toHaveLength(0);
  });

  it('gives PREVIEW_MISMATCH for changed args, with no insert', async () => {
    const { args } = await confirmCreate();
    const code = await codeOf(confirmShiftWrite(makeSupabase(), CTX, 'create_shift', { ...args, position: 'Server' }));
    expect(code).toBe('PREVIEW_MISMATCH');
    expect(inserts()).toHaveLength(0);
  });
});

describe('simulateScheduleChange', () => {
  const update = (id: string, over: Row = {}) => ({ action: 'update', shift_id: id, ...over });
  const create = (day: number) => ({
    action: 'create',
    employee_id: 'e-ben',
    start: `2026-12-${String(day).padStart(2, '0')}T10:00`,
    end: `2026-12-${String(day).padStart(2, '0')}T14:00`,
    position: 'Cook',
  });
  const windowReads = () =>
    state.selects.filter((s) => s.table === 'shifts' && s.columns === 'id, employee_id, start_time, end_time, break_duration, status');
  const targetReads = () => state.selects.filter((s) => s.table === 'shifts' && s.columns === SHIFT_WRITE_COLUMNS);

  /** A client whose RPCs answer after 1 ms. It records the most conflict RPCs in flight at one time. */
  function slowRpcSupabase() {
    const base = makeSupabase();
    const peak = { now: 0, max: 0 };
    const rpc = async (name: string, args: Row) => {
      const counted = name.startsWith('check_');
      if (counted) peak.max = Math.max(peak.max, ++peak.now);
      await new Promise((r) => setTimeout(r, 1));
      if (counted) peak.now--;
      return base.rpc(name, args);
    };
    return { client: { ...base, rpc }, peak };
  }

  it('gives INVALID_ARGUMENTS for 21 changes', async () => {
    const changes = Array.from({ length: 21 }, (_, i) => create((i % 20) + 1));
    expect(await codeOf(simulateScheduleChange(makeSupabase(), CTX, { changes }))).toBe('INVALID_ARGUMENTS');
  });

  it('gives INVALID_ARGUMENTS for no changes or an unknown action', async () => {
    expect(await codeOf(simulateScheduleChange(makeSupabase(), CTX, { changes: [] }))).toBe('INVALID_ARGUMENTS');
    expect(await codeOf(simulateScheduleChange(makeSupabase(), CTX, {}))).toBe('INVALID_ARGUMENTS');
    const bad = { changes: [{ action: 'move', shift_id: 's-1' }] };
    expect(await codeOf(simulateScheduleChange(makeSupabase(), CTX, bad))).toBe('INVALID_ARGUMENTS');
  });

  it('gives INVALID_ARGUMENTS for an inherited object name as the action', async () => {
    for (const action of ['constructor', 'toString', '__proto__']) {
      const bad = { changes: [{ action, shift_id: 's-1' }] };
      expect(await codeOf(simulateScheduleChange(makeSupabase(), CTX, bad))).toBe('INVALID_ARGUMENTS');
    }
  });

  it('reads one window for each group of changes, so changes far apart do not read the span between them', async () => {
    state.rows.shifts.push(shift('s-far', { start_time: '2027-03-01T22:00:00Z', end_time: '2027-03-02T03:00:00Z' }));
    const args = { changes: [update('s-1', { break: 10 }), update('s-far', { break: 10 })] };
    const out = await simulateScheduleChange(makeSupabase(), CTX, args);
    expect(out.changes).toHaveLength(2);
    expect(windowReads()).toHaveLength(2);
  });

  it('gives SHIFT_NOT_FOUND for a cross-restaurant shift_id', async () => {
    const args = { changes: [update('s-x', { break: 10 })] };
    expect(await codeOf(simulateScheduleChange(makeSupabase(), CTX, args))).toBe('SHIFT_NOT_FOUND');
  });

  it('gives EMPLOYEE_NOT_FOUND for an inactive employee', async () => {
    const args = { changes: [{ ...create(3), employee_id: 'e-old' }] };
    expect(await codeOf(simulateScheduleChange(makeSupabase(), CTX, args))).toBe('EMPLOYEE_NOT_FOUND');
  });

  it('applies the changes in order', async () => {
    const args = { changes: [update('s-1', { break: 10 }), update('s-1', { position: 'Host' })] };
    const out = await simulateScheduleChange(makeSupabase(), CTX, args);
    expect(out.changes).toHaveLength(2);
    expect(out.changes[0].after).toMatchObject({ break: 10, position: 'Server' });
    expect(out.changes[1].before).toMatchObject({ break: 10, position: 'Server' });
    expect(out.changes[1].after).toMatchObject({ break: 10, position: 'Host' });
  });

  it('gives INVALID_ARGUMENTS for a change to a shift that an earlier change deletes', async () => {
    const args = { changes: [{ action: 'delete', shift_id: 's-1' }, update('s-1', { break: 10 })] };
    expect(await codeOf(simulateScheduleChange(makeSupabase(), CTX, args))).toBe('INVALID_ARGUMENTS');
  });

  it('marks a conflict that the changes add as new', async () => {
    const args = {
      changes: [{ action: 'create', employee_id: 'e-ana', start: '2026-12-01T17:00', end: '2026-12-01T20:00', position: 'Bar' }],
    };
    const out = await simulateScheduleChange(makeSupabase(), CTX, args);
    expect(out.changes[0].before).toBeNull();
    expect(out.changes[0].conflicts.some((c) => c.type === 'overlap' && c.new)).toBe(true);
  });

  it('makes 1 target read, 1 window read, 1 sales call, and at most 6 RPCs at one time for 20 changes', async () => {
    state.caps = { 'view:pay_rates': true, 'view:pos_sales': true };
    state.rows.staffing_settings = [{ restaurant_id: RID, lookback_weeks: 4, target_labor_pct: 25 }];
    for (let i = 2; i <= 11; i++) state.rows.shifts.push(shift(`s-${i}`, { start_time: `2026-12-${String(i).padStart(2, '0')}T22:00:00Z`, end_time: `2026-12-${String(i + 1).padStart(2, '0')}T03:00:00Z` }));
    const changes = [
      ...Array.from({ length: 10 }, (_, i) => update(`s-${i + 2}`, { break: 15 })),
      ...Array.from({ length: 10 }, (_, i) => create(i + 10)),
    ];
    const { client, peak } = slowRpcSupabase();
    const out = await simulateScheduleChange(client, CTX, { changes });
    expect(out.changes).toHaveLength(20);
    expect(targetReads().length).toBeLessThanOrEqual(1);
    expect(windowReads().length).toBeLessThanOrEqual(1);
    expect(state.rpcCalls.filter((c) => c.name === 'get_hourly_sales_pattern')).toHaveLength(1);
    expect(state.rpcCalls.filter((c) => c.name === 'check_timeoff_conflict').length).toBeGreaterThan(0);
    expect(peak.max).toBeLessThanOrEqual(6);
    expect(Array.isArray(out.labor)).toBe(true);
    expect(state.mutations).toEqual([]);
    expect(state.invokes).toEqual([]);
  });

  it('writes nothing for a delete', async () => {
    const out = await simulateScheduleChange(makeSupabase(), CTX, { changes: [{ action: 'delete', shift_id: 's-1' }] });
    expect(out.changes[0]).toMatchObject({ action: 'delete_shift', shift_id: 's-1', after: null });
    expect(state.mutations).toEqual([]);
    expect(state.rows.shifts.some((r) => r.id === 's-1')).toBe(true);
  });
});

describe('runScheduleWriteTool (T10)', () => {
  const ctx = { restaurantId: 'r1', tz: 'America/Chicago', now: new Date('2026-12-01T12:00:00Z') };
  const noDb = new Proxy({}, { get: () => { throw new Error('no DB call expected'); } });

  it('maps a ShiftWriteError of the preview to { ok: false, error }', async () => {
    const out = await runScheduleWriteTool(noDb, ctx, 'update_shift', { notify: true });
    expect(out).toEqual({ ok: false, error: { code: 'INVALID_ARGUMENTS', message: 'shift_id is required.' } });
  });

  it('sends confirmed: true to the confirm, which needs a token', async () => {
    const out = await runScheduleWriteTool(noDb, ctx, 'delete_shift', { shift_id: 's1', notify: false, confirmed: true });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('PREVIEW_REQUIRED');
  });

  it('maps a bad simulate call to INVALID_ARGUMENTS', async () => {
    const out = await runScheduleWriteTool(noDb, ctx, 'simulate_schedule_change', { changes: [] });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('INVALID_ARGUMENTS');
  });

  it('rejects a tool that is not a schedule tool', async () => {
    const out = await runScheduleWriteTool(noDb, ctx, 'get_kpis', {});
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('INVALID_ARGUMENTS');
  });
});

describe('update_shift trade texts and withdrawn notices (shift trade gaps D4, D9)', () => {
  const detailOf = (out: { conflicts: { type: string; detail?: string }[] }) =>
    out.conflicts.find((c) => c.type === 'open_trade')?.detail;

  async function confirmArgs(args: Row) {
    const p = await buildPreview(makeSupabase(), CTX, 'update_shift', args);
    return { ...args, confirmed: true, preview_token: p.preview_token };
  }

  it('says the trade is cancelled for an employee change', async () => {
    state.rows.shift_trades.push({ id: 't-1', restaurant_id: RID, offered_shift_id: 's-1', status: 'pending_approval' });
    const out = await buildPreview(makeSupabase(), CTX, 'update_shift', { shift_id: 's-1', employee_id: 'e-ben', notify: false });
    expect(detailOf(out)).toBe('the pending_approval trade t-1 is cancelled: the shift moves to another employee');
  });

  it('keeps the trade with the holder for a change of time', async () => {
    state.rows.shift_trades.push({ id: 't-1', restaurant_id: RID, offered_shift_id: 's-1', status: 'open' });
    const out = await buildPreview(makeSupabase(), CTX, 'update_shift', { shift_id: 's-1', start: '2026-12-01T15:00', notify: false });
    expect(detailOf(out)).toBe('the open trade t-1 stays with the current holder');
  });

  it('keeps the delete text', async () => {
    state.rows.shift_trades.push({ id: 't-1', restaurant_id: RID, offered_shift_id: 's-1', status: 'open' });
    const out = await buildPreview(makeSupabase(), CTX, 'delete_shift', { shift_id: 's-1', notify: false });
    expect(detailOf(out)).toBe('the delete also deletes the open trade t-1');
  });

  it('sends withdrawn for the trade that the reassign cancelled', async () => {
    const s1 = state.rows.shifts[0];
    const moved = () => s1.employee_id === 'e-ben';
    // The fake has no trigger. The trade reads as cancelled once the shift moved, as the trigger does.
    const trade: Row = { id: 't-1', restaurant_id: RID, offered_shift_id: 's-1' };
    Object.defineProperties(trade, {
      status: { enumerable: true, get: () => (moved() ? 'cancelled' : 'open') },
      cancel_reason: { enumerable: true, get: () => (moved() ? 'shift_reassigned' : null) },
    });
    state.rows.shift_trades.push(trade);
    const args = await confirmArgs({ shift_id: 's-1', employee_id: 'e-ben', notify: false });
    const result = await confirmShiftWrite(makeSupabase(), CTX, 'update_shift', args);
    expect(state.invokes).toContainEqual({ name: 'send-shift-trade-notification', body: { tradeId: 't-1', action: 'withdrawn' } });
    expect(result.trade_notices).toEqual([{ trade_id: 't-1', notification: 'sent' }]);
  });

  it('sends no withdrawn notice when the trade stays open', async () => {
    state.rows.shift_trades.push({ id: 't-1', restaurant_id: RID, offered_shift_id: 's-1', status: 'open', cancel_reason: null });
    const args = await confirmArgs({ shift_id: 's-1', start: '2026-12-01T15:00', notify: false });
    const result = await confirmShiftWrite(makeSupabase(), CTX, 'update_shift', args);
    expect(state.invokes.filter((v) => v.name === 'send-shift-trade-notification')).toHaveLength(0);
    expect(result.trade_notices ?? []).toEqual([]);
  });
});
