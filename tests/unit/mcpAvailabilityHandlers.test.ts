import { describe, it, expect } from 'vitest';
import {
  runGetAvailability,
  runUpdateAvailability,
  runAddAvailabilityException,
  canUseAvailabilityTool,
} from '../../supabase/functions/_shared/mcpAvailabilityTools';

const TZ = 'America/Chicago';
const R = 'rest-1';
const E = 'emp-1';

type Row = Record<string, unknown>;
type RpcResult = { data: unknown; error: { code?: string; message: string } | null };
type RpcHandler = (args: Record<string, unknown>) => RpcResult;

/**
 * A fake supabase client. from() applies eq/gte/gt/lte/lt filters and limit
 * to in-memory rows. rpc() calls the handler for the function name and keeps
 * a log of the calls.
 */
function fakeClient(tables: Record<string, Row[]>, rpcs: Record<string, RpcHandler> = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const from = (table: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    let max = Infinity;
    let single = false;
    const run = () => {
      const rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r))).slice(0, max);
      return { data: single ? rows[0] ?? null : rows, error: null };
    };
    const b = {
      select: () => b,
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), b),
      neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), b),
      gte: (c: string, v: string) => (filters.push((r) => String(r[c]) >= v), b),
      gt: (c: string, v: string) => (filters.push((r) => String(r[c]) > v), b),
      lte: (c: string, v: string) => (filters.push((r) => String(r[c]) <= v), b),
      lt: (c: string, v: string) => (filters.push((r) => String(r[c]) < v), b),
      order: () => b,
      limit: (n: number) => ((max = n), b),
      maybeSingle: () => ((single = true), b),
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
        Promise.resolve(run()).then(ok, bad),
    };
    return b;
  };
  const rpc = (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args });
    const h = rpcs[fn];
    return Promise.resolve(h ? h(args) : { data: null, error: { message: `no fake for ${fn}` } });
  };
  return { client: { from, rpc }, calls };
}

/** Wrap a client and record each `from:<table>` and `rpc:<fn>` call in order. */
function recordingClient(client: ReturnType<typeof fakeClient>['client'], order: string[]) {
  return {
    from: (t: string) => (order.push(`from:${t}`), client.from(t)),
    rpc: (fn: string, a: Record<string, unknown>) => (order.push(`rpc:${fn}`), client.rpc(fn, a)),
  };
}

const employees = [{ id: E, name: 'Ana', restaurant_id: R }];
const capabilityRpc = (granted: string[]): RpcHandler => (args) => ({
  data: granted.includes(String(args.p_capability)),
  error: null,
});

// Monday 2027-03-01, 12:00 local (CST).
const NOW = new Date('2027-03-01T18:00:00Z');

describe('runGetAvailability', () => {
  it('returns the local window, the stored frame, and the display mismatch', async () => {
    const { client } = fakeClient({
      employees,
      employee_availability: [{
        id: 'a1', restaurant_id: R, employee_id: E, day_of_week: 5, is_available: true,
        start_time_local: '10:00:00', end_time_local: '18:00:00',
        start_time: '16:00:00', end_time: '00:00:00', notes: null,
      }],
      availability_exceptions: [{
        id: 'x1', restaurant_id: R, employee_id: E, date: '2027-03-14', is_available: true,
        start_time: '01:00:00', end_time: '04:00:00', reason: 'late shift ok',
      }],
    });
    const res = await runGetAvailability({}, R, client, TZ, NOW);
    expect(res.ok).toBe(true);
    const data = res.data;
    expect(data.tz).toBe(TZ);
    expect(typeof data.how_to_read).toBe('string');
    expect(data.recurring[0]).toMatchObject({
      employee_id: E, employee_name: 'Ana', day: 'friday', day_of_week: 5,
      available: true, start: '10:00', end: '18:00',
      stored: {
        frame: 'local', start_time_local: '10:00:00', end_time_local: '18:00:00',
        start_time_utc_legacy: '16:00:00', end_time_utc_legacy: '00:00:00',
      },
    });
    expect(data.exceptions[0]).toMatchObject({
      employee_id: E, date: '2027-03-14', available: true, start: '20:00', end: '23:00',
      note: 'late shift ok',
      stored: { frame: 'utc', start_time: '01:00:00', end_time: '04:00:00' },
      ui_shows: { start: '19:00', end: '22:00' },
      display_mismatch: true,
    });
  });

  it('keeps a large read under the text budget and sets truncated', async () => {
    const row = (i: number) => ({
      id: `a${i}`, restaurant_id: R, employee_id: E, day_of_week: i % 7, is_available: false,
      start_time_local: '00:00:00', end_time_local: '23:59:00', notes: null,
    });
    const { client } = fakeClient({ employees, availability_exceptions: [],
      employee_availability: Array.from({ length: 300 }, (_, i) => row(i)) });
    const res = await runGetAvailability({}, R, client, TZ, NOW);
    expect(JSON.stringify(res.data).length).toBeLessThan(38_000);
    expect(res.data.truncated).toBe(true);
    expect(res.data.omitted_rows.recurring).toBeGreaterThan(0);
  });

  it('flags a recurring row with null local columns as a data problem', async () => {
    const { client } = fakeClient({
      employees,
      employee_availability: [{
        id: 'a1', restaurant_id: R, employee_id: E, day_of_week: 1, is_available: true,
        start_time_local: null, end_time_local: null, start_time: '15:00:00', end_time: '23:00:00', notes: null,
      }],
      availability_exceptions: [],
    });
    const res = await runGetAvailability({}, R, client, TZ, NOW);
    expect(res.data.recurring[0].data_problem).toBeTruthy();
  });

  it('does not add ui_shows when the UI shows the same value', async () => {
    const { client } = fakeClient({
      employees,
      employee_availability: [],
      availability_exceptions: [{
        id: 'x1', restaurant_id: R, employee_id: E, date: '2027-03-10', is_available: true,
        start_time: '16:00:00', end_time: '20:00:00', reason: null,
      }],
    });
    const res = await runGetAvailability({ employee_id: E }, R, client, TZ, NOW);
    expect(res.data.exceptions[0]).toMatchObject({ start: '10:00', end: '14:00' });
    expect(res.data.exceptions[0].ui_shows).toBeUndefined();
    expect(res.data.exceptions[0].display_mismatch).toBeUndefined();
  });
});

describe('runUpdateAvailability', () => {
  const tables = () => ({
    employees,
    employee_availability: [],
    availability_exceptions: [{
      id: 'x1', restaurant_id: R, employee_id: E, date: '2027-03-12', is_available: false,
      start_time: null, end_time: null, reason: null,
    }],
    shifts: [
      // Friday 2027-03-05 17:00 to 23:00 local (CST = UTC-6).
      { id: 's1', restaurant_id: R, employee_id: E, start_time: '2027-03-05T23:00:00Z',
        end_time: '2027-03-06T05:00:00Z', position: 'Server', status: 'published' },
      // Friday 2027-03-05 11:00 to 15:00 local: inside the window.
      { id: 's2', restaurant_id: R, employee_id: E, start_time: '2027-03-05T17:00:00Z',
        end_time: '2027-03-05T21:00:00Z', position: 'Server', status: 'published' },
    ],
  });

  it('returns the preview shape with the token from SQL', async () => {
    const { client, calls } = fakeClient(tables(), {
      availability_write_token: () => ({ data: 'tok-1', error: null }),
    });
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'friday', start: '10:00', end: '18:00', preview: true },
      R, client, TZ, NOW,
    );
    expect(res.ok).toBe(true);
    expect(res.data).toMatchObject({
      preview: true,
      tz: TZ,
      change: { employee: 'Ana', day: 'friday' },
      stored_after: { start_time_local: '10:00:00', end_time_local: '18:00:00' },
      preview_token: 'tok-1',
    });
    expect(res.data.conflicting_shifts).toEqual([{
      shift_id: 's1', date: '2027-03-05', start: '17:00', end: '23:00',
      position: 'Server', status: 'published', reason: 'ends after 18:00',
    }]);
    expect(res.data.skipped_dates).toContainEqual({
      date: '2027-03-12', reason: 'exception on this date has priority',
    });
    expect(res.data.message).toMatch(/confirmed: true/);
    const tokenCall = calls.find((c) => c.fn === 'availability_write_token');
    expect(tokenCall?.args).toMatchObject({
      p_restaurant_id: R, p_employee_id: E, p_kind: 'recurring', p_day_of_week: 5,
      p_date: null, p_is_available: true, p_start: '10:00', p_end: '18:00', p_note: null,
    });
    expect(calls.some((c) => c.fn === 'mcp_set_recurring_availability')).toBe(false);
  });

  it('passes the preview token to the confirm and returns the read row', async () => {
    const { client, calls } = fakeClient(tables(), {
      mcp_set_recurring_availability: () => ({
        data: {
          id: 'a9', restaurant_id: R, employee_id: E, day_of_week: 5, is_available: true,
          start_time_local: '10:00:00', end_time_local: '18:00:00',
          start_time: '16:00:00', end_time: '00:00:00', notes: null,
        },
        error: null,
      }),
    });
    const res = await runUpdateAvailability(
      { employee_id: E, day: 5, start: '10:00', end: '18:00', confirmed: true, preview_token: 'tok-1' },
      R, client, TZ, NOW,
    );
    expect(res.ok).toBe(true);
    expect(res.data.row).toMatchObject({ day: 'friday', start: '10:00', end: '18:00', employee_name: 'Ana' });
    const call = calls.find((c) => c.fn === 'mcp_set_recurring_availability');
    expect(call?.args).toMatchObject({
      p_restaurant_id: R, p_employee_id: E, p_day_of_week: 5, p_is_available: true,
      p_start_local: '10:00', p_end_local: '18:00', p_note: null, p_token: 'tok-1',
    });
  });

  it('returns the committed row with a null name when the employee read fails', async () => {
    const { client: base } = fakeClient(tables(), {
      mcp_set_recurring_availability: () => ({
        data: {
          id: 'a9', restaurant_id: R, employee_id: E, day_of_week: 5, is_available: true,
          start_time_local: '10:00:00', end_time_local: '18:00:00',
          start_time: '16:00:00', end_time: '00:00:00', notes: null,
        },
        error: null,
      }),
    });
    const failing = {
      from: (t: string) => {
        if (t !== 'employees') return base.from(t);
        const b = {
          select: () => b, eq: () => b, maybeSingle: () => b,
          then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
            Promise.resolve({ data: null, error: { message: 'read failed' } }).then(ok, bad),
        };
        return b;
      },
      rpc: base.rpc,
    };
    const res = await runUpdateAvailability(
      { employee_id: E, day: 5, start: '10:00', end: '18:00', confirmed: true, preview_token: 'tok-1' },
      R, failing, TZ, NOW,
    );
    expect(res.ok).toBe(true);
    expect(res.data.row).toMatchObject({ day: 'friday', employee_name: null });
  });

  it('does not map a serialization failure (40001) to STALE_PREVIEW', async () => {
    const { client } = fakeClient(tables(), {
      mcp_set_recurring_availability: () => ({ data: null, error: { code: '40001', message: 'could not serialize access' } }),
    });
    await expect(runUpdateAvailability(
      { employee_id: E, day: 'friday', start: '10:00', end: '18:00', confirmed: true, preview_token: 't' },
      R, client, TZ, NOW,
    )).rejects.toThrow(/could not serialize access/);
  });

  it('maps SQLSTATE PT409 to STALE_PREVIEW', async () => {
    const { client } = fakeClient(tables(), {
      mcp_set_recurring_availability: () => ({ data: null, error: { code: 'PT409', message: 'STALE_PREVIEW' } }),
    });
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'friday', start: '10:00', end: '18:00', confirmed: true, preview_token: 'old' },
      R, client, TZ, NOW,
    );
    expect(res.ok).toBe(false);
    expect(res.error.code).toBe('STALE_PREVIEW');
    expect(res.error.message).toMatch(/preview/i);
  });

  it('retries the confirm one time on a deadlock', async () => {
    let n = 0;
    const { client } = fakeClient(tables(), {
      mcp_set_recurring_availability: () => (++n === 1
        ? { data: null, error: { code: '40P01', message: 'deadlock detected' } }
        : { data: { id: 'a9', employee_id: E, day_of_week: 5, is_available: false,
          start_time_local: '00:00:00', end_time_local: '23:59:00', notes: null }, error: null }),
    });
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'friday', unavailable: true, confirmed: true, preview_token: 't' },
      R, client, TZ, NOW,
    );
    expect(n).toBe(2);
    expect(res.ok).toBe(true);
  });

  it('maps 42501 to TOOL_PERMISSION_DENIED', async () => {
    const { client } = fakeClient(tables(), {
      mcp_set_recurring_availability: () => ({ data: null, error: { code: '42501', message: 'forbidden' } }),
    });
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'friday', start: '10:00', end: '18:00', confirmed: true, preview_token: 't' },
      R, client, TZ, NOW,
    );
    expect(res.error.code).toBe('TOOL_PERMISSION_DENIED');
  });

  it('rejects a confirm without a preview token', async () => {
    const { client, calls } = fakeClient(tables());
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'friday', start: '10:00', end: '18:00', confirmed: true },
      R, client, TZ, NOW,
    );
    expect(res.error.code).toBe('INVALID_ARGUMENTS');
    expect(calls).toHaveLength(0);
  });

  it('returns EMPLOYEE_NOT_FOUND for an employee of another restaurant', async () => {
    const { client } = fakeClient({ ...tables(), employees: [{ id: E, name: 'Ana', restaurant_id: 'other' }] }, {
      availability_write_token: () => ({ data: 'tok-1', error: null }),
    });
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'friday', start: '10:00', end: '18:00', preview: true },
      R, client, TZ, NOW,
    );
    expect(res.error.code).toBe('EMPLOYEE_NOT_FOUND');
  });

  it('maps a 23503 from the token RPC to EMPLOYEE_NOT_FOUND', async () => {
    const { client } = fakeClient(tables(), {
      availability_write_token: () => ({ data: null, error: { code: '23503', message: 'employee not in restaurant' } }),
    });
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'friday', start: '10:00', end: '18:00', preview: true },
      R, client, TZ, NOW,
    );
    expect(res.error.code).toBe('EMPLOYEE_NOT_FOUND');
  });

  it('gets the preview token before it reads any table', async () => {
    const order: string[] = [];
    const { client } = fakeClient(tables(), {
      availability_write_token: () => ({ data: 'tok-1', error: null }),
    });
    const logged = recordingClient(client, order);
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'friday', start: '10:00', end: '18:00', preview: true },
      R, logged, TZ, NOW,
    );
    expect(res.ok).toBe(true);
    expect(order[0]).toBe('rpc:availability_write_token');
    expect(order.filter((o) => o === 'rpc:availability_write_token')).toHaveLength(1);
  });
});

describe('runUpdateAvailability conflict rules', () => {
  // Saturday 2027-03-06 01:00 to 02:30 local (CST = UTC-6).
  const early = { id: 's9', restaurant_id: R, employee_id: E, start_time: '2027-03-06T07:00:00Z',
    end_time: '2027-03-06T08:30:00Z', position: 'Server', status: 'published' };

  it('does not list a cancelled shift', async () => {
    const { client } = fakeClient({
      employees, employee_availability: [], availability_exceptions: [],
      shifts: [{ id: 'c1', restaurant_id: R, employee_id: E, start_time: '2027-03-05T23:00:00Z',
        end_time: '2027-03-06T05:00:00Z', position: 'Server', status: 'cancelled' }],
    }, { availability_write_token: () => ({ data: 't', error: null }) });
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'friday', start: '10:00', end: '18:00', preview: true }, R, client, TZ, NOW,
    );
    expect(res.data.conflicting_shifts).toEqual([]);
  });

  it('accepts an early shift that the overnight window of the previous day covers', async () => {
    const { client } = fakeClient({
      employees, availability_exceptions: [], shifts: [early],
      employee_availability: [{
        id: 'a1', restaurant_id: R, employee_id: E, day_of_week: 5, is_available: true,
        start_time_local: '20:00:00', end_time_local: '03:00:00', notes: null,
      }],
    }, { availability_write_token: () => ({ data: 't', error: null }) });
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'saturday', start: '10:00', end: '18:00', preview: true }, R, client, TZ, NOW,
    );
    expect(res.data.conflicting_shifts).toEqual([]);
  });

  const friOvernight = {
    id: 'a1', restaurant_id: R, employee_id: E, day_of_week: 5, is_available: true,
    start_time_local: '20:00:00', end_time_local: '03:00:00', notes: null,
  };

  it('lists a new Saturday conflict when the Friday overnight window gets shorter', async () => {
    const { client } = fakeClient({
      employees, availability_exceptions: [], shifts: [early],
      employee_availability: [friOvernight, {
        id: 'a2', restaurant_id: R, employee_id: E, day_of_week: 6, is_available: true,
        start_time_local: '10:00:00', end_time_local: '18:00:00', notes: null,
      }],
    }, { availability_write_token: () => ({ data: 't', error: null }) });
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'friday', start: '20:00', end: '00:00', preview: true }, R, client, TZ, NOW,
    );
    expect(res.data.conflicting_shifts).toEqual([{
      shift_id: 's9', date: '2027-03-06', start: '01:00', end: '02:30',
      position: 'Server', status: 'published', reason: 'starts before 10:00',
    }]);
  });

  it('lists no Saturday conflict when Saturday has no rows (the RPC rule)', async () => {
    const { client } = fakeClient({
      employees, availability_exceptions: [], shifts: [early],
      employee_availability: [friOvernight],
    }, { availability_write_token: () => ({ data: 't', error: null }) });
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'friday', start: '20:00', end: '00:00', preview: true }, R, client, TZ, NOW,
    );
    expect(res.data.conflicting_shifts).toEqual([]);
  });

  it('accepts a Saturday early shift on an unavailable Saturday when Friday is overnight', async () => {
    const { client } = fakeClient({
      employees, availability_exceptions: [], shifts: [early],
      employee_availability: [friOvernight],
    }, { availability_write_token: () => ({ data: 't', error: null }) });
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'saturday', unavailable: true, preview: true }, R, client, TZ, NOW,
    );
    expect(res.data.conflicting_shifts).toEqual([]);
  });

  it('keeps the Saturday early shift when Friday stays overnight and Saturday is unavailable', async () => {
    const { client } = fakeClient({
      employees, availability_exceptions: [], shifts: [early],
      employee_availability: [
        { ...friOvernight, start_time_local: '18:00:00', end_time_local: '23:00:00' },
        { id: 'a2', restaurant_id: R, employee_id: E, day_of_week: 6, is_available: false,
          start_time_local: null, end_time_local: null, notes: null },
      ],
    }, { availability_write_token: () => ({ data: 't', error: null }) });
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'friday', start: '20:00', end: '03:00', preview: true }, R, client, TZ, NOW,
    );
    expect(res.data.conflicting_shifts).toEqual([]);
  });

  it('puts a Saturday exception date into skipped_dates for a Friday overnight change', async () => {
    const { client } = fakeClient({
      employees, shifts: [early],
      employee_availability: [friOvernight, {
        id: 'a2', restaurant_id: R, employee_id: E, day_of_week: 6, is_available: true,
        start_time_local: '10:00:00', end_time_local: '18:00:00', notes: null,
      }],
      availability_exceptions: [{
        id: 'x2', restaurant_id: R, employee_id: E, date: '2027-03-06', is_available: false,
        start_time: null, end_time: null, reason: null,
      }],
    }, { availability_write_token: () => ({ data: 't', error: null }) });
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'friday', start: '20:00', end: '00:00', preview: true }, R, client, TZ, NOW,
    );
    expect(res.data.skipped_dates).toContainEqual({ date: '2027-03-06', reason: 'exception on this date has priority' });
    expect(res.data.conflicting_shifts).toEqual([]);
  });
});

describe('per-segment conflict check (RPC step 3)', () => {
  const token = { availability_write_token: () => ({ data: 't', error: null }) };
  const row = (id: string, day: number, start: string | null, end: string | null, available = true) => ({
    id, restaurant_id: R, employee_id: E, day_of_week: day, is_available: available,
    start_time_local: start, end_time_local: end, notes: null,
  });
  const shift = (id: string, start: string, end: string) => ({
    id, restaurant_id: R, employee_id: E, start_time: start, end_time: end, position: 'Server', status: 'published',
  });
  // Friday 2027-03-05 22:00 to Saturday 2027-03-06 01:00 local (CST = UTC-6).
  const lateFri = shift('sA', '2027-03-06T04:00:00Z', '2027-03-06T07:00:00Z');

  it('Example A: a Friday change gives no conflict when the Saturday row covers the Saturday part', async () => {
    const { client } = fakeClient({
      employees, availability_exceptions: [], shifts: [lateFri],
      employee_availability: [row('a1', 5, '16:00:00', '00:00:00'), row('a2', 6, '00:00:00', '04:00:00')],
    }, token);
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'friday', start: '16:00', end: '00:00', preview: true }, R, client, TZ, NOW,
    );
    expect(res.data.conflicting_shifts).toEqual([]);
  });

  it('Example B: setting Saturday unavailable flags a Friday shift that runs into Saturday', async () => {
    // Friday 2027-03-05 18:00 to Saturday 01:00 local.
    const s = shift('sB', '2027-03-06T00:00:00Z', '2027-03-06T07:00:00Z');
    const { client } = fakeClient({
      employees, availability_exceptions: [], shifts: [s],
      employee_availability: [row('a1', 5, '17:00:00', '00:00:00')],
    }, token);
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'saturday', unavailable: true, preview: true }, R, client, TZ, NOW,
    );
    expect(res.data.conflicting_shifts).toEqual([{
      shift_id: 'sB', date: '2027-03-05', start: '18:00', end: '01:00',
      position: 'Server', status: 'published', reason: 'unavailable on this day (on 2027-03-06)',
    }]);
  });

  it('flags a shift from the day before when an exception makes the date unavailable', async () => {
    const { client } = fakeClient({
      employees, availability_exceptions: [], shifts: [lateFri],
      // The Friday overnight row covers the Saturday hours, but the exception has priority (step 3a).
      employee_availability: [row('a1', 5, '20:00:00', '02:00:00')],
    }, { availability_write_token: () => ({ data: 'tok-x', error: null }) });
    const res = await runAddAvailabilityException(
      { employee_id: E, date: '2027-03-06', unavailable: true, preview: true }, R, client, TZ,
    );
    expect(res.data.conflicting_shifts).toEqual([{
      shift_id: 'sA', date: '2027-03-05', start: '22:00', end: '01:00',
      position: 'Server', status: 'published', reason: 'unavailable on this day (on 2027-03-06)',
    }]);
  });

  it('uses the stored exception of the day before for a shift that crosses into the date', async () => {
    const { client } = fakeClient({
      employees, shifts: [lateFri], employee_availability: [],
      // Friday 2027-03-05 exception 16:00 to 23:00 local, stored as UTC clocks.
      availability_exceptions: [{
        id: 'x1', restaurant_id: R, employee_id: E, date: '2027-03-05', is_available: true,
        start_time: '22:00:00', end_time: '05:00:00', reason: null,
      }],
    }, { availability_write_token: () => ({ data: 'tok-x', error: null }) });
    const res = await runAddAvailabilityException(
      { employee_id: E, date: '2027-03-06', start: '00:00', end: '04:00', preview: true }, R, client, TZ,
    );
    expect(res.data.conflicting_shifts.map((c: { reason: string }) => c.reason)).toEqual(['ends after 23:00']);
  });

  it('checks the Sunday part of a shift on the spring change date 2027-03-14 in America/Chicago', async () => {
    // Saturday 2027-03-13 20:00 CST to Sunday 2027-03-14 03:00 CDT.
    const s = shift('sD', '2027-03-14T02:00:00Z', '2027-03-14T08:00:00Z');
    const tablesFor = (sundayEnd: string) => ({
      employees, availability_exceptions: [], shifts: [s],
      employee_availability: [row('a2', 0, '00:00:00', sundayEnd)],
    });
    const preview = { employee_id: E, day: 'saturday', start: '18:00', end: '00:00', preview: true };
    const ok = await runUpdateAvailability(preview, R, fakeClient(tablesFor('04:00:00'), token).client, TZ, NOW);
    expect(ok.data.conflicting_shifts).toEqual([]);
    const short = await runUpdateAvailability(preview, R, fakeClient(tablesFor('02:30:00'), token).client, TZ, NOW);
    expect(short.data.conflicting_shifts).toEqual([{
      shift_id: 'sD', date: '2027-03-13', start: '20:00', end: '03:00',
      position: 'Server', status: 'published', reason: 'ends after 02:30 (on 2027-03-14)',
    }]);
  });

  it('checks the W+1 date after the last W date of the 28-day range', async () => {
    // Today + 27 is Sunday 2027-03-28. Monday 2027-03-29 01:00 to 02:30 CDT.
    const s = shift('sE', '2027-03-29T06:00:00Z', '2027-03-29T07:30:00Z');
    const { client } = fakeClient({
      employees, availability_exceptions: [], shifts: [s],
      employee_availability: [row('a0', 0, '20:00:00', '03:00:00'), row('a1', 1, '10:00:00', '18:00:00')],
    }, token);
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'sunday', start: '20:00', end: '00:00', preview: true }, R, client, TZ, NOW,
    );
    expect(res.data.conflicting_shifts).toEqual([{
      shift_id: 'sE', date: '2027-03-29', start: '01:00', end: '02:30',
      position: 'Server', status: 'published', reason: 'starts before 10:00',
    }]);
  });
});

describe('runAddAvailabilityException', () => {
  const tables = () => ({ employees, availability_exceptions: [], shifts: [] });

  it('gets the preview token before it reads any table', async () => {
    const order: string[] = [];
    const { client } = fakeClient(tables(), {
      availability_write_token: () => ({ data: 'tok-x', error: null }),
    });
    const logged = recordingClient(client, order);
    const res = await runAddAvailabilityException(
      { employee_id: E, date: '2027-03-12', start: '10:00', end: '18:00', preview: true },
      R, logged, TZ,
    );
    expect(res.ok).toBe(true);
    expect(order[0]).toBe('rpc:availability_write_token');
    expect(order.filter((o) => o === 'rpc:availability_write_token')).toHaveLength(1);
  });

  it('puts the UTC clocks with the end anchor in the token and the preview', async () => {
    const { client, calls } = fakeClient(tables(), {
      availability_write_token: () => ({ data: 'tok-x', error: null }),
    });
    const res = await runAddAvailabilityException(
      { employee_id: E, date: '2027-03-14', start: '20:00', end: '00:00', preview: true },
      R, client, TZ,
    );
    expect(res.ok).toBe(true);
    expect(res.data).toMatchObject({
      preview: true,
      stored_after: { start_time: '01:00:00', end_time: '05:00:00' },
      preview_token: 'tok-x',
      conflicting_shifts: [],
    });
    expect(calls.find((c) => c.fn === 'availability_write_token')?.args).toMatchObject({
      p_kind: 'exception', p_date: '2027-03-14', p_day_of_week: null, p_is_available: true,
      p_start: '20:00', p_end: '00:00', p_start_utc: '01:00:00', p_end_utc: '05:00:00',
    });
  });

  it('passes the UTC clocks and the token to the confirm', async () => {
    const { client, calls } = fakeClient(tables(), {
      mcp_set_availability_exception: () => ({
        data: { id: 'x2', employee_id: E, date: '2027-03-14', is_available: true,
          start_time: '01:00:00', end_time: '05:00:00', reason: null },
        error: null,
      }),
    });
    const res = await runAddAvailabilityException(
      { employee_id: E, date: '2027-03-14', start: '20:00', end: '00:00', confirmed: true, preview_token: 'tok-x' },
      R, client, TZ,
    );
    expect(res.ok).toBe(true);
    expect(res.data.row).toMatchObject({ date: '2027-03-14', start: '20:00', end: '00:00' });
    expect(calls.find((c) => c.fn === 'mcp_set_availability_exception')?.args).toMatchObject({
      p_date: '2027-03-14', p_is_available: true, p_start_local: '20:00', p_end_local: '00:00',
      p_start_utc: '01:00:00', p_end_utc: '05:00:00', p_note: null, p_token: 'tok-x',
    });
  });

  it('sends null times for an unavailable exception', async () => {
    const { client, calls } = fakeClient(tables(), {
      availability_write_token: () => ({ data: 't', error: null }),
    });
    await runAddAvailabilityException(
      { employee_id: E, date: '2027-03-14', unavailable: true, preview: true }, R, client, TZ,
    );
    expect(calls.find((c) => c.fn === 'availability_write_token')?.args).toMatchObject({
      p_is_available: false, p_start: null, p_end: null, p_start_utc: null, p_end_utc: null,
    });
  });

  it('rejects a time in the spring gap before any database call', async () => {
    const { client, calls } = fakeClient(tables());
    const res = await runAddAvailabilityException(
      { employee_id: E, date: '2027-03-14', start: '02:30', end: '06:00', preview: true }, R, client, TZ,
    );
    expect(res.error.code).toBe('INVALID_ARGUMENTS');
    expect(calls).toHaveLength(0);
  });

  it('maps PT409 to STALE_PREVIEW', async () => {
    const { client } = fakeClient(tables(), {
      mcp_set_availability_exception: () => ({ data: null, error: { code: 'PT409', message: 'STALE_PREVIEW' } }),
    });
    const res = await runAddAvailabilityException(
      { employee_id: E, date: '2027-03-14', unavailable: true, confirmed: true, preview_token: 'old' },
      R, client, TZ,
    );
    expect(res.error.code).toBe('STALE_PREVIEW');
  });
});

describe('write preview text budget', () => {
  it('keeps the update preview under the MCP text limit with a 40,000-character note', async () => {
    const { client } = fakeClient({
      employees,
      employee_availability: [{
        id: 'a1', restaurant_id: R, employee_id: E, day_of_week: 5, is_available: true,
        start_time_local: '09:00:00', end_time_local: '17:00:00', start_time: null, end_time: null,
        notes: 'n'.repeat(40_000),
      }],
      availability_exceptions: [],
      shifts: [],
    }, { availability_write_token: () => ({ data: 'tok-big', error: null }) });
    const res = await runUpdateAvailability(
      { employee_id: E, day: 'friday', start: '10:00', end: '18:00', preview: true },
      R, client, TZ, NOW,
    );
    const text = JSON.stringify(res.data);
    expect(text.length).toBeLessThan(38_000);
    expect(JSON.parse(text).preview_token).toBe('tok-big');
    expect(res.data.preview_truncated).toBe(true);
  });

  it('keeps the exception preview under the MCP text limit with a 40,000-character new note', async () => {
    const { client } = fakeClient(
      { employees, availability_exceptions: [], shifts: [] },
      { availability_write_token: () => ({ data: 'tok-x', error: null }) },
    );
    const res = await runAddAvailabilityException(
      { employee_id: E, date: '2027-03-12', unavailable: true, note: 'x'.repeat(40_000), preview: true },
      R, client, TZ,
    );
    const text = JSON.stringify(res.data);
    expect(text.length).toBeLessThan(38_000);
    expect(JSON.parse(text).preview_token).toBe('tok-x');
  });
});

describe('canUseAvailabilityTool', () => {
  it('lets view:payroll read but not write', async () => {
    const { client } = fakeClient({}, { user_has_capability: capabilityRpc(['view:payroll']) });
    expect(await canUseAvailabilityTool('get_availability', R, client)).toBe(true);
    expect(await canUseAvailabilityTool('update_availability', R, client)).toBe(false);
    expect(await canUseAvailabilityTool('add_availability_exception', R, client)).toBe(false);
  });

  it('lets edit:scheduling write', async () => {
    const { client } = fakeClient({}, { user_has_capability: capabilityRpc(['edit:scheduling']) });
    expect(await canUseAvailabilityTool('update_availability', R, client)).toBe(true);
    expect(await canUseAvailabilityTool('add_availability_exception', R, client)).toBe(true);
  });

  it('denies staff with no capability, and an unknown tool', async () => {
    const { client } = fakeClient({}, { user_has_capability: capabilityRpc([]) });
    expect(await canUseAvailabilityTool('get_availability', R, client)).toBe(false);
    const all = fakeClient({}, { user_has_capability: capabilityRpc(['edit:scheduling', 'view:scheduling']) });
    expect(await canUseAvailabilityTool('get_kpis', R, all.client)).toBe(false);
  });
});
