import { describe, expect, it, vi } from 'vitest';

import {
  PUNCH_PAGE_SIZE,
  fetchTipPoolGaps,
  fetchTipPoolGapsOrNull,
  findTipPoolGaps,
  hoursByEmployeeDay,
} from '../../supabase/functions/_shared/tipPoolGaps';

const CHI = 'America/Chicago';

function punch(employeeId: string, type: 'clock_in' | 'clock_out', time: string) {
  return {
    id: `${employeeId}-${type}-${time}`,
    restaurant_id: 'rest-1',
    employee_id: employeeId,
    punch_type: type,
    punch_time: time,
  };
}

const employees = [
  { id: 'alfredo', name: 'Alfredo Dominguez', status: 'active', compensation_type: 'hourly', tip_eligible: true },
  { id: 'susannah', name: 'Susannah Norris', status: 'active', compensation_type: 'hourly', tip_eligible: null },
  { id: 'helena', name: 'Helena Luna', status: 'active', compensation_type: 'hourly', tip_eligible: true },
  { id: 'corey', name: 'Corey Trussell', status: 'active', compensation_type: 'hourly', tip_eligible: false },
  { id: 'trainee', name: 'Trainee', status: 'active', compensation_type: 'hourly', tip_eligible: true },
];

// 12-01 (CST): Susannah 09:55-13:35, Helena 17:00-23:00, Corey 10:09-17:30,
// Trainee 18:00-22:00. Alfredo works 12-04 only. Helena gets a share.
const punches = [
  punch('susannah', 'clock_in', '2026-12-01T15:55:05Z'),
  punch('susannah', 'clock_out', '2026-12-01T19:35:37Z'),
  punch('helena', 'clock_in', '2026-12-01T23:00:00Z'),
  punch('helena', 'clock_out', '2026-12-02T05:00:00Z'),
  punch('corey', 'clock_in', '2026-12-01T16:09:19Z'),
  punch('corey', 'clock_out', '2026-12-01T23:30:55Z'),
  punch('trainee', 'clock_in', '2026-12-02T00:00:00Z'),
  punch('trainee', 'clock_out', '2026-12-02T04:00:00Z'),
  punch('alfredo', 'clock_in', '2026-12-04T23:26:55Z'),
  punch('alfredo', 'clock_out', '2026-12-05T02:35:04Z'),
];

const splits = [
  { id: 'split-1201', split_date: '2026-12-01', items: [{ employee_id: 'helena', amount: 5000 }] },
];

describe('hoursByEmployeeDay', () => {
  it('puts each shift on the restaurant day of its clock-in', () => {
    const hours = hoursByEmployeeDay(punches, CHI);
    expect(hours.helena).toEqual({ '2026-12-01': 6 });
    expect(hours.trainee).toEqual({ '2026-12-01': 4 });
    expect(Object.keys(hours.alfredo)).toEqual(['2026-12-04']);
  });
});

describe('findTipPoolGaps', () => {
  it('lists eligible people with hours and no share, and skips excluded people', () => {
    const rows = findTipPoolGaps({
      splits,
      employees,
      hours: hoursByEmployeeDay(punches, CHI),
      excludedBySplit: { 'split-1201': ['trainee'] },
    });

    expect(rows).toEqual([{ employee_id: 'susannah', name: 'Susannah Norris', date: '2026-12-01', hours: 3.68 }]);
  });

  it('counts a $0 share as not in the pool', () => {
    const rows = findTipPoolGaps({
      splits: [{ id: 's', split_date: '2026-12-01', items: [{ employee_id: 'helena', amount: 0 }] }],
      employees: employees.filter((e) => e.id === 'helena'),
      hours: hoursByEmployeeDay(punches, CHI),
      excludedBySplit: {},
    });

    expect(rows.map((r) => r.employee_id)).toEqual(['helena']);
  });

  it('only checks days that have a split', () => {
    const rows = findTipPoolGaps({
      splits,
      employees: employees.filter((e) => e.id === 'alfredo'),
      hours: hoursByEmployeeDay(punches, CHI),
      excludedBySplit: {},
    });
    expect(rows).toEqual([]);
  });
});

describe('fetchTipPoolGaps', () => {
  interface Call { table: string; filters: Array<[string, unknown[]]> }

  function fakeClient(data: Record<string, unknown[]>, errors: Record<string, string> = {}) {
    const calls: Call[] = [];
    const client = {
      from(table: string) {
        const call: Call = { table, filters: [] };
        calls.push(call);
        const builder: Record<string, unknown> = {};
        let range: [number, number] | null = null;
        let single = false;
        builder.maybeSingle = () => {
          single = true;
          return builder;
        };
        const orderBy: string[] = [];
        let after: { column: string; key: string; id: string } | null = null;
        builder.or = (filter: string) => {
          call.filters.push(['or', [filter]]);
          // The keyset cursor: `col.gt."key",and(col.eq."key",id.gt."id")`.
          const m = /^(\w+)\.gt\."([^"]*)",and\(\w+\.eq\."[^"]*",id\.gt\."([^"]*)"\)$/.exec(filter);
          if (m) after = { column: m[1], key: m[2], id: m[3] };
          return builder;
        };
        for (const name of ['select', 'eq', 'gte', 'lte', 'in', 'order']) {
          builder[name] = (...args: unknown[]) => {
            call.filters.push([name, args]);
            if (name === 'order') orderBy.push(args[0] as string);
            return builder;
          };
        }
        builder.range = (from: number, to: number) => {
          range = [from, to];
          call.filters.push(['range', [from, to]]);
          return builder;
        };
        builder.then = (resolve: (v: unknown) => void) => {
          if (errors[table]) return resolve({ data: null, error: { message: errors[table] } });
          let rows = [...(data[table] ?? [])] as Array<Record<string, string>>;
          if (orderBy.length > 0) {
            rows.sort((a, b) => {
              for (const col of orderBy) {
                const c = String(a[col]).localeCompare(String(b[col]));
                if (c !== 0) return c;
              }
              return 0;
            });
          }
          if (after) {
            const cur = after;
            rows = rows.filter(
              (r) => r[cur.column] > cur.key || (r[cur.column] === cur.key && r.id > cur.id),
            );
          }
          if (single) return resolve({ data: rows[0] ?? null, error: null });
          return resolve({ data: range ? rows.slice(range[0], range[1] + 1) : rows, error: null });
        };
        return builder;
      },
    };
    return { client, calls };
  }

  it('reads the restaurant data for the split days and returns the gaps', async () => {
    const { client, calls } = fakeClient({
      employees,
      time_punches: punches,
      tip_split_exclusions: [{ tip_split_id: 'split-1201', employee_id: 'trainee' }],
    });

    const rows = await fetchTipPoolGaps(client, { restaurantId: 'rest-1', splits, timeZone: CHI });

    expect(rows.map((r) => r.employee_id)).toEqual(['susannah']);
    const punchCall = calls.find((c) => c.table === 'time_punches');
    expect(punchCall?.filters).toContainEqual(['eq', ['restaurant_id', 'rest-1']]);
    // 2026-12-01 00:00 CST = 06:00Z; the end adds the overnight look-ahead.
    expect(punchCall?.filters).toContainEqual(['gte', ['punch_time', '2026-12-01T06:00:00.000Z']]);
    // The end of 2026-12-01 CST is 2026-12-02T05:59:59.999Z, plus 18 hours of look-ahead.
    expect(punchCall?.filters).toContainEqual(['lte', ['punch_time', '2026-12-02T23:59:59.999Z']]);
    expect(calls.find((c) => c.table === 'employees')?.filters).toContainEqual(['eq', ['restaurant_id', 'rest-1']]);
    expect(calls.find((c) => c.table === 'tip_split_exclusions')?.filters).toContainEqual([
      'in',
      ['tip_split_id', ['split-1201']],
    ]);
  });

  it('reads every page of punches past the 1000-row cap', async () => {
    // 1,200 dummy punches from someone else on 12-01, then Susannah's shift.
    const filler = Array.from({ length: PUNCH_PAGE_SIZE + 200 }, (_, i) => ({
      ...punch('filler', i % 2 === 0 ? 'clock_in' : 'clock_out', `2026-12-01T10:${String(i % 60).padStart(2, '0')}:00Z`),
      id: `filler-${String(i).padStart(5, '0')}`,
    }));
    const { client, calls } = fakeClient({
      employees: employees.filter((e) => e.id === 'susannah'),
      time_punches: [...filler, ...punches.filter((p) => p.employee_id === 'susannah')],
    });

    const rows = await fetchTipPoolGaps(client, { restaurantId: 'rest-1', splits, timeZone: CHI });

    expect(rows.map((r) => r.employee_id)).toEqual(['susannah']);
    const punchCalls = calls.filter((c) => c.table === 'time_punches');
    expect(punchCalls).toHaveLength(2);
    // Keyset paging: the second page starts after the last (punch_time, id)
    // of the first page, with no offset.
    expect(punchCalls[1].filters).toContainEqual(['range', [0, PUNCH_PAGE_SIZE - 1]]);
    expect(punchCalls[1].filters.some(([name]) => name === 'or')).toBe(true);
  });

  it('reports no gaps for a percentage contribution restaurant, and skips the other reads', async () => {
    const { client, calls } = fakeClient({
      tip_pool_settings: [{ pooling_model: 'percentage_contribution' }],
      employees,
      time_punches: punches,
      tip_split_exclusions: [],
    });

    await expect(fetchTipPoolGaps(client, { restaurantId: 'rest-1', splits, timeZone: CHI })).resolves.toEqual([]);
    expect(calls.map((c) => c.table)).toEqual(['tip_pool_settings']);
  });

  it('checks the gaps in the full pool model', async () => {
    const { client, calls } = fakeClient({
      tip_pool_settings: [{ pooling_model: 'full_pool' }],
      employees,
      time_punches: punches,
      tip_split_exclusions: [{ tip_split_id: 'split-1201', employee_id: 'trainee' }],
    });

    const rows = await fetchTipPoolGaps(client, { restaurantId: 'rest-1', splits, timeZone: CHI });

    expect(rows.map((r) => r.employee_id)).toEqual(['susannah']);
    expect(calls.find((c) => c.table === 'tip_pool_settings')?.filters).toContainEqual(['eq', ['active', true]]);
  });

  it('reads every page of exclusions past the 1000-row cap', async () => {
    // 1,200 exclusions of other people come first; the trainee row is last.
    const others = Array.from({ length: 1200 }, (_, i) => ({ tip_split_id: 'split-1201', employee_id: `a${String(i).padStart(4, '0')}` }));
    const { client, calls } = fakeClient({
      employees,
      time_punches: punches,
      tip_split_exclusions: [...others, { tip_split_id: 'split-1201', employee_id: 'trainee' }],
    });

    const rows = await fetchTipPoolGaps(client, { restaurantId: 'rest-1', splits, timeZone: CHI });

    expect(rows.map((r) => r.employee_id)).toEqual(['susannah']);
    expect(calls.filter((c) => c.table === 'tip_split_exclusions')).toHaveLength(2);
  });

  it('makes no query when there are no splits', async () => {
    const { client, calls } = fakeClient({});
    await expect(fetchTipPoolGaps(client, { restaurantId: 'rest-1', splits: [], timeZone: CHI })).resolves.toEqual([]);
    expect(calls).toEqual([]);
  });

  it('throws a read error', async () => {
    const { client } = fakeClient({}, { tip_split_exclusions: 'denied' });
    await expect(fetchTipPoolGaps(client, { restaurantId: 'rest-1', splits, timeZone: CHI })).rejects.toThrow(
      'Failed to fetch tip exclusions: denied',
    );
  });

  describe('fetchTipPoolGapsOrNull', () => {
    it('returns the rows when the check works', async () => {
      const { client } = fakeClient({ employees, time_punches: punches, tip_split_exclusions: [] });
      const result = await fetchTipPoolGapsOrNull(client, { restaurantId: 'rest-1', splits, timeZone: CHI });
      expect(result.error).toBeUndefined();
      expect(result.rows?.map((r) => r.employee_id)).toContain('susannah');
    });

    it('returns null rows and the error, and logs it, when a read fails', async () => {
      const { client } = fakeClient({}, { tip_split_exclusions: 'denied' });
      const log = vi.fn();
      const result = await fetchTipPoolGapsOrNull(client, { restaurantId: 'rest-1', splits, timeZone: CHI }, log);
      expect(result).toEqual({ rows: null, error: 'Failed to fetch tip exclusions: denied' });
      expect(log).toHaveBeenCalledWith('[get_tip_summary] the tip pool gap check failed', {
        restaurant_id: 'rest-1',
        error: 'Failed to fetch tip exclusions: denied',
      });
    });
  });
});
