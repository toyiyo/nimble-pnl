import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runFindCoverage, NEAR_SHIFT_LIMIT } from '../../supabase/functions/_shared/mcpFindCoverageTool';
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
}

type Result = { data: unknown; error: { message: string } | null };

interface Fake {
  employees?: unknown[];
  near?: unknown[];
  wide?: unknown[] | ((page: number) => unknown[]);
  rpc?: Result;
  employeesError?: string;
  nearError?: string;
}

function isNear(call: Call) {
  return call.table === 'shifts' && call.range === undefined;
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
        if (table !== 'shifts') {
          if (fake.employeesError) return { data: null, error: { message: fake.employeesError } };
          return { data: fake.employees ?? [], error: null };
        }
        if (isNear(call)) {
          if (fake.nearError) return { data: null, error: { message: fake.nearError } };
          return { data: fake.near ?? [], error: null };
        }
        const page = call.range ? call.range[0] / (call.range[1] - call.range[0] + 1) : 0;
        const wide = typeof fake.wide === 'function' ? fake.wide(page) : page === 0 ? fake.wide ?? [] : [];
        return { data: wide, error: null };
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
const EMP = (id: string, name = id) => ({ id, name, position: 'Server', area: 'FOH', date_of_birth: null, is_minor: false, status: 'active' });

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

  it('loads near shifts around the slot and wide shifts for the week and the streak', async () => {
    const { calls } = await run(BASE, { employees: [EMP('a')] });
    const near = calls.find(isNear)!;
    expect(near.filters).toEqual(expect.arrayContaining([
      ['eq', 'restaurant_id', RID],
      ['neq', 'status', 'cancelled'],
      ['gte', 'start_time', '2026-11-30T14:00:00.000Z'],
      ['lte', 'start_time', '2026-12-03T04:00:00.000Z'],
    ]));
    expect(near.limit).toBe(NEAR_SHIFT_LIMIT);
    const wide = calls.find((c) => c.table === 'shifts' && c.range)!;
    // Local days 2026-11-25 to 2026-12-07 in Chicago.
    expect(wide.filters).toEqual(expect.arrayContaining([
      ['gte', 'start_time', '2026-11-25T06:00:00.000Z'],
      ['lte', 'start_time', '2026-12-08T05:59:59.999Z'],
    ]));
    const emp = calls.find((c) => c.table !== 'shifts')!;
    expect(emp.table).toBe('employees_secure');
    expect(emp.filters).toEqual(expect.arrayContaining([['eq', 'restaurant_id', RID], ['eq', 'is_active', true]]));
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

  it('cuts candidates to the limit and keeps the total', async () => {
    const employees = ['a', 'b', 'c'].map((id) => EMP(id));
    const { res } = await run({ ...BASE, limit: 2 }, { employees });
    expect(res.ok && res.data.candidates.length).toBe(2);
    expect(res.ok && res.data.candidates_total).toBe(3);
  });

  it('uses the overlap rule on the near shifts', async () => {
    const near = [{ id: 's1', employee_id: 'a', start_time: '2026-12-01T21:00:00Z', end_time: '2026-12-02T01:00:00Z', status: 'scheduled' }];
    const { res } = await run(BASE, { employees: [EMP('a')], near });
    expect(res.ok && res.data.excluded[0].reasons).toEqual([{ code: 'overlap', message: 'Works 2026-12-01 15:00-19:00' }]);
  });

  it('pages the wide shifts and counts all pages', async () => {
    const page = (n: number) => Array.from({ length: n }, (_, i) => ({
      id: `w${n}-${i}`, employee_id: 'a', start_time: '2026-11-30T15:00:00Z', end_time: '2026-11-30T15:06:00Z', status: 'scheduled', break_duration: 0,
    }));
    const { res, calls } = await run(BASE, { employees: [EMP('a')], wide: (p) => (p === 0 ? page(1000) : p === 1 ? page(10) : []) });
    expect(calls.filter((c) => c.table === 'shifts' && c.range).length).toBe(2);
    expect(res.ok && res.data.candidates[0].week_hours).toBe(101);
  });

  it('names the shifts in data_limits when the wide pages hit their cap', async () => {
    const full = Array.from({ length: 1000 }, (_, i) => ({ id: `w${i}`, employee_id: 'z', start_time: '2026-11-30T15:00:00Z', end_time: '2026-11-30T16:00:00Z', status: 'scheduled' }));
    const { res } = await run(BASE, { employees: [EMP('a')], wide: () => full });
    expect(res.ok && res.data.data_limits).toEqual({
      sources: ['shifts'],
      note: 'These sources hit their row limit. week_hours and consecutive_days can be too low.',
    });
  });

  it('names employees in data_limits at the employee cap', async () => {
    const employees = Array.from({ length: 500 }, (_, i) => EMP(`e${String(i).padStart(3, '0')}`));
    const { res } = await run(BASE, { employees });
    expect(res.ok && res.data.data_limits?.sources).toEqual(['employees']);
  });
});

describe('runFindCoverage fail closed', () => {
  it('returns DATA_LIMIT when the near shifts reach the limit', async () => {
    const near = Array.from({ length: NEAR_SHIFT_LIMIT }, (_, i) => ({ id: `n${i}`, employee_id: 'z', start_time: '2026-12-01T10:00:00Z', end_time: '2026-12-01T11:00:00Z', status: 'scheduled' }));
    const { res } = await run(BASE, { employees: [EMP('a')], near });
    expect(res).toMatchObject({ ok: false, error: { code: 'DATA_LIMIT' } });
  });

  it('returns DATA_LIMIT when the conflict check reaches 1000 rows', async () => {
    const data = Array.from({ length: 1000 }, (_, i) => ({ employee_id: `x${i}`, has_recurring_availability: true, conflicts: [] }));
    const { res } = await run(BASE, { employees: [EMP('a')], rpc: { data, error: null } });
    expect(res).toMatchObject({ ok: false, error: { code: 'DATA_LIMIT' } });
  });

  it('returns DATA_LIMIT when an employee has no conflict row', async () => {
    const { res } = await run(BASE, { employees: [EMP('a')], rpc: { data: [], error: null } });
    expect(res).toMatchObject({ ok: false, error: { code: 'DATA_LIMIT' } });
  });

  it('throws on an RPC error', async () => {
    await expect(run(BASE, { employees: [EMP('a')], rpc: { data: null, error: { message: 'boom' } } }))
      .rejects.toThrow('Failed to fetch slot conflicts: boom');
  });

  it('throws on a query error', async () => {
    await expect(run(BASE, { employeesError: 'nope' })).rejects.toThrow('Failed to fetch employees: nope');
    await expect(run(BASE, { employees: [EMP('a')], nearError: 'bad' })).rejects.toThrow('Failed to fetch shifts: bad');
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
    expect(JSON.stringify(res.data).length).toBeLessThan(38_000);
    expect(res.data.messages_omitted).toBe(true);
    expect(res.data.excluded_total).toBe(400);
    expect(res.data.excluded.length).toBeLessThan(400);
    expect(res.data.excluded_cut).toBe(true);
    expect(res.data.excluded[0].reasons).toEqual([{ code: 'availability' }]);
  });
});

describe('find_coverage registration', () => {
  const tool = getTools('r1', 'owner').find((t) => t.name === 'find_coverage');

  it('is in the registry and gated on view:scheduling or view:payroll', () => {
    expect(tool).toBeDefined();
    expect(isCapabilityGatedTool('find_coverage')).toBe(true);
  });

  it('is hidden when the user has neither capability', () => {
    expect(getTools('r1', 'owner', { hasSchedulingOrPayroll: false }).some((t) => t.name === 'find_coverage')).toBe(false);
  });

  it('requires date, start and end', () => {
    expect(missingRequiredArgs('find_coverage', {})).toEqual(['date', 'start', 'end']);
    expect(missingRequiredArgs('find_coverage', BASE)).toEqual([]);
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
