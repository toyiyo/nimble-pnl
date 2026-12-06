import { describe, expect, it } from 'vitest';

import {
  fetchTipPoolGaps,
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
        for (const name of ['select', 'eq', 'gte', 'lte', 'in', 'order']) {
          builder[name] = (...args: unknown[]) => {
            call.filters.push([name, args]);
            return builder;
          };
        }
        builder.then = (resolve: (v: unknown) => void) =>
          resolve(errors[table] ? { data: null, error: { message: errors[table] } } : { data: data[table] ?? [], error: null });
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
    expect(calls.find((c) => c.table === 'employees')?.filters).toContainEqual(['eq', ['restaurant_id', 'rest-1']]);
    expect(calls.find((c) => c.table === 'tip_split_exclusions')?.filters).toContainEqual([
      'in',
      ['tip_split_id', ['split-1201']],
    ]);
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
});
