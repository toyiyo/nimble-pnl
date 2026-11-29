import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MAX_SHIFT_ROWS, runFindCoverage, TEXT_LIMIT } from '../../supabase/functions/_shared/mcpFindCoverageTool';
import * as findCoverage from '../../supabase/functions/_shared/findCoverage';
import { MAX_CONSECUTIVE_DAYS } from '../../supabase/functions/_shared/schedule-validator';
import { MIN_REST_HOURS } from '../../supabase/functions/_shared/shiftWarnings';
import { buildMcpTools } from '../../supabase/functions/_shared/mcpHandler';
import {
  getTools,
  isCapabilityGatedTool,
  missingRequiredArgs,
} from '../../supabase/functions/_shared/tools-registry';

interface Call {
  table: string;
  select: string;
  filters: [string, string, unknown][];
  range?: [number, number];
  limit?: number;
  or?: string;
}

type Result = { data: unknown; error: { message: string } | null };

interface Fake {
  employees?: unknown[];
  /** All shift rows in the window. The mock serves them by range, like PostgREST. */
  shifts?: unknown[];
  /** The PostgREST max_rows. Default 1000. */
  maxRows?: number;
  /** Runs after each shift page is served, for example to delete a row between two requests. */
  afterShiftPage?: (fake: Fake) => void;
  rpc?: Result;
  employeesError?: string;
  shiftsError?: string;
}

/** Serve one page like PostgREST: rows after the keyset cursor in `or`, at most limit and max_rows rows. */
function shiftRows(fake: Fake, call: Call): unknown[] {
  const all = (fake.shifts ?? []) as { id: string }[];
  let from = 0;
  if (call.or) {
    const lastId = /id\.gt\."([^"]+)"/.exec(call.or)?.[1];
    from = all.findIndex((r) => r.id === lastId) + 1;
  }
  const count = Math.min(call.limit ?? Number.MAX_SAFE_INTEGER, fake.maxRows ?? 1000);
  const page = all.slice(from, from + count);
  fake.afterShiftPage?.(fake);
  return page;
}

function makeSupabase(fake: Fake) {
  const calls: Call[] = [];
  const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  const supabase = {
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      if (fake.rpc) return fake.rpc;
      const ids = (fake.employees ?? []).map((e) => (e as { id: string }).id);
      return { data: ids.map((id) => ({ employee_id: id, has_recurring_availability: true, conflicts: [] })), error: null };
    }),
    from: vi.fn((table: string) => {
      const call: Call = { table, select: '', filters: [] };
      calls.push(call);
      const result = (): Result => {
        if (table === 'shifts') {
          if (fake.shiftsError) return { data: null, error: { message: fake.shiftsError } };
          return { data: shiftRows(fake, call), error: null };
        }
        if (fake.employeesError) return { data: null, error: { message: fake.employeesError } };
        return { data: fake.employees ?? [], error: null };
      };
      const chain: Record<string, unknown> = {
        select: (s: string) => ((call.select = s), chain),
        eq: (c: string, v: unknown) => (call.filters.push(['eq', c, v]), chain),
        neq: (c: string, v: unknown) => (call.filters.push(['neq', c, v]), chain),
        gte: (c: string, v: unknown) => (call.filters.push(['gte', c, v]), chain),
        lte: (c: string, v: unknown) => (call.filters.push(['lte', c, v]), chain),
        order: () => chain,
        limit: (n: number) => ((call.limit = n), chain),
        range: (a: number, b: number) => ((call.range = [a, b]), chain),
        or: (f: string) => ((call.or = f), chain),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej),
      };
      return chain;
    }),
  };
  return { supabase, calls, rpcCalls };
}

const RID = 'r1';
const TZ = 'America/Chicago';
const BASE = { date: '2026-12-01', start: '16:00', end: '22:00' };
const EMP = (id: string, name = id) => ({ id, name, position: 'Server', area: 'FOH', date_of_birth: null, is_minor: false });
const SHIFT = (id: string, employee_id: string, start: string, end: string) =>
  ({ id, employee_id, start_time: start, end_time: end, status: 'scheduled', break_duration: 0 });

async function run(args: Record<string, unknown>, fake: Fake = {}, tz = TZ) {
  const m = makeSupabase(fake);
  const res = await runFindCoverage(args, RID, m.supabase, tz);
  return { res, ...m };
}

describe('runFindCoverage arguments', () => {
  it.each([
    [{ ...BASE, date: '2026-13-01' }, 'date must be a real YYYY-MM-DD date.'],
    [{ ...BASE, date: undefined }, 'date must be a real YYYY-MM-DD date.'],
    [{ ...BASE, start: '24:00' }, 'start must be HH:MM, 00:00 to 23:59.'],
    [{ ...BASE, start: '25:00' }, 'start must be HH:MM, 00:00 to 23:59.'],
    [{ ...BASE, end: '7pm' }, 'end must be HH:MM, 00:00 to 23:59.'],
    [{ ...BASE, end: '16:00' }, 'end must not equal start.'],
    [{ ...BASE, limit: 0 }, 'limit must be an integer from 1 to 100.'],
    [{ ...BASE, limit: 101 }, 'limit must be an integer from 1 to 100.'],
    [{ ...BASE, limit: 2.5 }, 'limit must be an integer from 1 to 100.'],
    [{ ...BASE, area: 5 }, 'area must be text.'],
    [{ ...BASE, position: ['x'] }, 'position must be text.'],
  ])('rejects %j', async (args, message) => {
    const { res, supabase } = await run(args);
    expect(res).toEqual({ ok: false, error: { code: 'INVALID_ARGUMENTS', message } });
    expect(supabase.from).not.toHaveBeenCalled();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it('rejects args that are not an object', async () => {
    const { res } = await run(null as unknown as Record<string, unknown>);
    expect(res).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } });
  });
});

describe('runFindCoverage slot instants', () => {
  it('converts local times with the restaurant time zone', async () => {
    const { res, rpcCalls } = await run(BASE, { employees: [EMP('a')] });
    expect(rpcCalls[0]).toEqual({
      name: 'get_slot_conflicts',
      args: { p_restaurant_id: RID, p_start: '2026-12-01T22:00:00.000Z', p_end: '2026-12-02T04:00:00.000Z' },
    });
    expect(res.ok && res.data.slot).toEqual({
      date: '2026-12-01', start: '16:00', end: '22:00', end_date: '2026-12-01', hours: 6,
      week_start: '2026-11-30', week_end: '2026-12-06',
    });
    expect(res.ok && res.data.tz).toBe(TZ);
  });

  it('ends an overnight slot on the next day', async () => {
    const { res, rpcCalls } = await run({ ...BASE, start: '22:00', end: '06:00' }, { employees: [EMP('a')] });
    expect(rpcCalls[0].args).toMatchObject({ p_start: '2026-12-02T04:00:00.000Z', p_end: '2026-12-02T12:00:00.000Z' });
    expect(res.ok && res.data.slot).toMatchObject({ end_date: '2026-12-02', hours: 8 });
  });

  it('counts the real hours on a fall-back night', async () => {
    const { res } = await run({ date: '2026-10-31', start: '22:00', end: '06:00' }, { employees: [EMP('a')] });
    expect(res.ok && res.data.slot).toMatchObject({ hours: 9, end_date: '2026-11-01' });
  });

  it('shows the real local start for a start time in a spring-forward gap', async () => {
    const { res } = await run({ date: '2027-03-14', start: '02:30', end: '08:00' }, { employees: [EMP('a')] });
    expect(res.ok && res.data.slot).toMatchObject({ start: '03:30', end: '08:00' });
  });

  it('loads one shift range for the week, the streak and the overlap checks', async () => {
    const { calls } = await run(BASE, { employees: [EMP('a')] });
    const shifts = calls.filter((c) => c.table === 'shifts');
    expect(shifts).toHaveLength(1);
    // Local days 2026-11-25 to 2026-12-07 in Chicago.
    expect(shifts[0].filters).toEqual(expect.arrayContaining([
      ['eq', 'restaurant_id', RID],
      ['neq', 'status', 'cancelled'],
      ['gte', 'start_time', '2026-11-25T06:00:00.000Z'],
      ['lte', 'start_time', '2026-12-08T05:59:59.999Z'],
    ]));
    const emp = calls.find((c) => c.table !== 'shifts')!;
    expect(emp.table).toBe('employees_secure');
    expect(emp.select).toBe('id, name, position, area, date_of_birth, is_minor');
    expect(emp.filters).toEqual(expect.arrayContaining([['eq', 'restaurant_id', RID], ['eq', 'is_active', true]]));
    expect(emp.limit).toBe(501);
  });
});

describe('runFindCoverage results', () => {
  it('ranks candidates, lists exclusions, and gives totals', async () => {
    const rpc = {
      data: [
        { employee_id: 'a', has_recurring_availability: true, conflicts: [] },
        { employee_id: 'b', has_recurring_availability: true, conflicts: [
          { type: 'time_off', source: null, status: 'approved', start_date: '2026-12-01', end_date: '2026-12-01', message: 'Time off approved (2026-12-01 to 2026-12-01)' },
        ] },
      ],
      error: null,
    };
    const { res } = await run({ ...BASE, position: 'Server' }, { employees: [EMP('a', 'Ana'), EMP('b', 'Ben')], rpc });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.candidates.map((c) => c.employee_id)).toEqual(['a']);
    expect(res.data.candidates[0]).toMatchObject({ position_match: true, area_match: null });
    expect(res.data.excluded).toEqual([{ employee_id: 'b', name: 'Ben', reasons: [{ code: 'time_off_approved', message: 'Time off approved (2026-12-01 to 2026-12-01)' }] }]);
    expect(res.data).toMatchObject({ candidates_total: 1, excluded_total: 1 });
    expect(res.data.rank_order).toEqual(['match', 'soft_flags', 'hours_left', 'consecutive_days', 'name']);
    expect(res.data.data_limits).toBeUndefined();
  });

  it('compares the hour cap on the raw slot length, not the rounded one', async () => {
    // 34 h 50 min this week. The slot 12:00-17:10 is 5 h 10 min (5.1667 h). Total: exactly 40 h.
    const shifts = [SHIFT('s1', 'a', '2026-11-30T06:00:00Z', '2026-12-01T16:50:00Z')];
    const { res } = await run({ ...BASE, start: '12:00', end: '17:10' }, { employees: [EMP('a')], shifts });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const c = res.data.candidates[0];
    expect(res.data.slot.hours).toBe(5.17);
    expect(c.hours_left_after_slot).toBe(0);
    expect(c.flags.map((f) => f.code)).not.toContain('over_hour_cap');
  });

  it('cuts candidates to the limit and keeps the total', async () => {
    const employees = ['a', 'b', 'c'].map((id) => EMP(id));
    const { res } = await run({ ...BASE, limit: 2 }, { employees });
    expect(res.ok && res.data.candidates.length).toBe(2);
    expect(res.ok && res.data.candidates_total).toBe(3);
  });

  it('uses the overlap rule on the loaded shifts', async () => {
    const shifts = [SHIFT('s1', 'a', '2026-12-01T21:00:00Z', '2026-12-02T01:00:00Z')];
    const { res } = await run(BASE, { employees: [EMP('a')], shifts });
    expect(res.ok && res.data.excluded[0].reasons).toEqual([{ code: 'overlap', message: 'Works 2026-12-01 15:00-19:00' }]);
  });

  const many = (n: number, employee = 'a') => Array.from({ length: n }, (_, i) =>
    SHIFT(`w${i}`, employee, '2026-11-30T15:00:00Z', '2026-11-30T15:06:00Z'));

  it('pages the shifts and counts all pages', async () => {
    const { res, calls } = await run(BASE, { employees: [EMP('a')], shifts: many(1010) });
    const pages = calls.filter((c) => c.table === 'shifts');
    expect(pages.map((c) => c.limit)).toEqual([1000, 1000, 1000]);
    expect(pages[0].or).toBeUndefined();
    expect(pages[1].or).toBe('start_time.gt."2026-11-30T15:00:00Z",and(start_time.eq."2026-11-30T15:00:00Z",id.gt."w999")');
    expect(res.ok && res.data.candidates[0].week_hours).toBe(101);
  });

  it('skips no shift when a row is deleted between two page reads', async () => {
    // Row 1000 overlaps the slot for employee b. Row 0 is deleted after the first page.
    // Offset paging would start page 2 at the old row 1001 and miss the overlap.
    const shifts: unknown[] = many(1010);
    shifts[1000] = SHIFT('overlap', 'b', '2026-12-01T21:00:00Z', '2026-12-02T01:00:00Z');
    let served = 0;
    const afterShiftPage = (fake: Fake) => {
      served += 1;
      if (served === 1) fake.shifts = (fake.shifts ?? []).slice(1);
    };
    const { res } = await run(BASE, { employees: [EMP('a'), EMP('b')], shifts, afterShiftPage });
    expect(res.ok && res.data.excluded.map((e) => [e.employee_id, e.reasons[0].code])).toEqual([['b', 'overlap']]);
  });

  it('reads every row when max_rows is below the page size', async () => {
    const { res } = await run(BASE, { employees: [EMP('a')], shifts: many(1010), maxRows: 400 });
    expect(res.ok && res.data.candidates[0].week_hours).toBe(101);
  });

  it('finds an overlap with a long shift that starts more than 32 h before the slot', async () => {
    // The slot is 2026-12-01 16:00-22:00 Chicago (22:00Z to 04:00Z). This shift starts 33 h before.
    const long = SHIFT('s1', 'a', '2026-11-30T13:00:00Z', '2026-12-01T23:00:00Z');
    const { res } = await run(BASE, { employees: [EMP('a')], shifts: [long] });
    expect(res.ok && res.data.excluded.map((e) => e.reasons[0].code)).toEqual(['overlap']);
  });

  it('names employees in data_limits only when there are more than 500', async () => {
    const make = (n: number) => Array.from({ length: n }, (_, i) => EMP(`e${String(i).padStart(3, '0')}`));
    const exact = await run(BASE, { employees: make(500) });
    expect(exact.res.ok && exact.res.data.data_limits).toBeUndefined();
    const over = await run(BASE, { employees: make(501) });
    expect(over.res.ok && over.res.data.data_limits).toEqual({
      sources: ['employees'],
      notes: ['The employee list hit its row limit. Some employees can be missing.'],
    });
    expect(over.res.ok && over.res.data.candidates_total).toBe(500);
  });
});

describe('runFindCoverage fail closed', () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => SHIFT(`w${i}`, 'z', '2026-11-30T15:00:00Z', '2026-11-30T16:00:00Z'));

  it('returns DATA_LIMIT when the shifts pass the cap', async () => {
    const { res } = await run(BASE, { employees: [EMP('a')], shifts: rows(MAX_SHIFT_ROWS + 1) });
    expect(res).toEqual({ ok: false, error: { code: 'DATA_LIMIT', message:
      'More than 10000 shifts start from 2026-11-25 to 2026-12-07. The overlap check cannot be complete.' } });
  });

  it('accepts exactly MAX_SHIFT_ROWS shifts', async () => {
    const { res } = await run(BASE, { employees: [EMP('a')], shifts: rows(MAX_SHIFT_ROWS) });
    expect(res.ok).toBe(true);
  });

  it('rethrows an error that is not a missing conflict row', async () => {
    const spy = vi.spyOn(findCoverage, 'rankCoverage').mockImplementation(() => { throw new TypeError('bug'); });
    await expect(run(BASE, { employees: [EMP('a')] })).rejects.toThrow('bug');
    spy.mockRestore();
  });

  it('returns DATA_LIMIT when the conflict check reaches 1000 rows', async () => {
    const data = Array.from({ length: 1000 }, (_, i) => ({ employee_id: `x${i}`, has_recurring_availability: true, conflicts: [] }));
    const { res } = await run(BASE, { employees: [EMP('a')], rpc: { data, error: null } });
    expect(res).toMatchObject({ ok: false, error: { code: 'DATA_LIMIT' } });
  });

  it('returns DATA_LIMIT when an employee has no conflict row', async () => {
    const { res } = await run(BASE, { employees: [EMP('a')], rpc: { data: [], error: null } });
    expect(res).toEqual({ ok: false, error: { code: 'DATA_LIMIT', message: 'The conflict check has no row for some employees. Try again.' } });
  });

  it('throws a generic message on an RPC error and logs the details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(run(BASE, { employees: [EMP('a')], rpc: { data: null, error: { message: 'permission denied for column x' } } }))
      .rejects.toThrow(/^Failed to fetch slot conflicts\.$/);
    expect(log).toHaveBeenCalledWith('find_coverage: failed to fetch slot conflicts', { message: 'permission denied for column x' });
    log.mockRestore();
  });

  it('throws a generic message on a query error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(run(BASE, { employeesError: 'nope' })).rejects.toThrow(/^Failed to fetch employees\.$/);
    await expect(run(BASE, { employees: [EMP('a')], shiftsError: 'bad' })).rejects.toThrow(/^Failed to fetch shifts\.$/);
    log.mockRestore();
  });
});

describe('runFindCoverage size', () => {
  it('deletes messages, then cuts excluded rows, to stay below the text limit', async () => {
    const employees = Array.from({ length: 400 }, (_, i) => EMP(`e${String(i).padStart(3, '0')}`, `Employee number ${i} with a long name`));
    const long = 'x'.repeat(300);
    const data = employees.map((e) => ({
      employee_id: e.id, has_recurring_availability: true,
      conflicts: [{ type: 'availability', source: 'recurring', status: null, start_date: null, end_date: null, message: long }],
    }));
    const { res } = await run(BASE, { employees, rpc: { data, error: null } });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(JSON.stringify(res.data).length).toBeLessThan(TEXT_LIMIT);
    expect(res.data.messages_omitted).toBe(true);
    expect(res.data.excluded_total).toBe(400);
    expect(res.data.excluded.length).toBeLessThan(400);
    expect(res.data.excluded_cut).toBe(true);
    expect(res.data.excluded[0].reasons).toEqual([{ code: 'availability' }]);
  });
});

describe('runFindCoverage size: candidates', () => {
  it('cuts the lowest-ranked candidates when the candidates alone are too long', async () => {
    const name = 'N'.repeat(400);
    const employees = Array.from({ length: 100 }, (_, i) => EMP(`e${String(i).padStart(3, '0')}`, `${name}${i}`));
    const { res } = await run({ ...BASE, limit: 100 }, { employees });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(JSON.stringify(res.data).length).toBeLessThan(TEXT_LIMIT);
    expect(res.data.candidates_cut).toBe(true);
    expect(res.data.candidates_total).toBe(100);
    expect(res.data.candidates.length).toBeGreaterThan(0);
    expect(res.data.candidates.length).toBeLessThan(100);
    expect(res.data.candidates[0].employee_id).toBe('e000');
    expect(res.data.excluded_cut).toBeUndefined();
  });
});

describe('find_coverage registration', () => {
  const tool = getTools('r1', 'owner').find((t) => t.name === 'find_coverage');

  it('is in the registry and gated on view:scheduling or view:payroll', () => {
    expect(tool).toBeDefined();
    expect(isCapabilityGatedTool('find_coverage')).toBe(true); // the gate is what hides the tool below
  });

  it('is hidden when the user has neither capability', () => {
    expect(getTools('r1', 'owner', { hasSchedulingOrPayroll: false }).some((t) => t.name === 'find_coverage')).toBe(false);
  });

  it('requires date, start and end', () => {
    expect(missingRequiredArgs('find_coverage', {})).toEqual(['date', 'start', 'end']);
    expect(missingRequiredArgs('find_coverage', BASE)).toEqual([]);
  });

  it('builds the rule numbers in the description from the shared constants', () => {
    expect(tool!.description).toContain(`less than ${MIN_REST_HOURS} h`);
    expect(tool!.description).toContain(`more than ${MAX_CONSECUTIVE_DAYS} days in a row`);
  });

  it('documents the rank order, the exclusions and the local times', () => {
    const d = tool!.description;
    expect(d).toMatch(/1\) position and area match.*2\) fewer flags.*3\) more hours left.*4\) fewer days in a row.*5\) name/s);
    expect(d).toMatch(/excluded/);
    expect(d).toMatch(/restaurant local time/);
    expect(Object.keys(tool!.parameters.properties).sort()).toEqual(['area', 'date', 'end', 'limit', 'position', 'start']);
  });

  it('is offered over MCP as a read-only tool with a title', () => {
    const mcp = buildMcpTools(['manager']).find((t) => t.name === 'find_coverage');
    expect(mcp).toBeDefined();
    expect(mcp!.title).toBe('Find coverage');
    expect(mcp!.annotations).toMatchObject({ readOnlyHint: true });
  });

  it('is dispatched by ai-execute-tool', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/ai-execute-tool/index.ts'), 'utf8');
    expect(src).toMatch(/case 'find_coverage':/);
    expect(src).toMatch(/runFindCoverage\(args, restaurant_id, supabase, restaurantTimeZone\)/);
  });
});
