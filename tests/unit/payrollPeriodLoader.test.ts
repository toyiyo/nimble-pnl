/**
 * loadPayrollPeriod (single labor engine, Task 9).
 *
 * Fixed UTC instants and calendar-day strings. The results do not depend on
 * the host timezone (TZ=America/Chicago, Pacific/Auckland and UTC).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

import {
  COMMISSION_WINDOW_CONCURRENCY,
  fetchCommissionWindows,
  loadPayrollPeriod,
  TIP_SPLIT_ID_CHUNK,
} from '../../supabase/functions/_shared/labor/payrollPeriod';
import type { LaborEmployee } from '../../supabase/functions/_shared/labor/types';
import { filterValue, makeLaborStubClient, type Row } from './helpers/laborStubClient';

const REST = 'rest-1';
const CHICAGO = 'America/Chicago';

function hourly(id: string): LaborEmployee {
  return {
    id,
    restaurant_id: REST,
    name: id,
    position: 'Cook',
    status: 'active',
    is_active: true,
    compensation_type: 'hourly',
    hourly_rate: 2000, // $20.00 an hour
  };
}

function salaried(id: string): LaborEmployee {
  return {
    id,
    restaurant_id: REST,
    name: id,
    position: 'Manager',
    status: 'active',
    is_active: true,
    compensation_type: 'salary',
    hourly_rate: 0,
    salary_amount: 70000, // $700 a week = $100 a day
    pay_period_type: 'weekly',
  };
}

function punch(id: string, employeeId: string, time: string, type: string): Row {
  return {
    id,
    employee_id: employeeId,
    restaurant_id: REST,
    punch_time: time,
    punch_type: type,
    created_at: time,
    updated_at: time,
    shift_id: null,
    notes: null,
    photo_path: null,
    device_info: null,
    location: null,
    created_by: null,
    modified_by: null,
  };
}

const week = { restaurantId: REST, startDay: '2026-03-02', endDay: '2026-03-08', timeZone: CHICAGO };

const PAGED_TABLES = [
  'time_punches',
  'tip_splits',
  'tip_split_items',
  'daily_labor_allocations',
  'employee_tips',
  'tip_payouts',
  'overtime_adjustments',
];

describe('loadPayrollPeriod', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('throws on employeeId null', async () => {
    const client = makeLaborStubClient({});
    await expect(
      loadPayrollPeriod(client, {
        ...week,
        employees: [hourly('e1')],
        employeeId: null,
      }),
    ).rejects.toThrow(/employeeId is null/);
    expect(client.records).toHaveLength(0);
  });

  it('throws on an empty employeeId', async () => {
    // '' is falsy: a truthiness scope would read every employee.
    const client = makeLaborStubClient({});
    await expect(
      loadPayrollPeriod(client, { ...week, employees: [hourly('e1')], employeeId: '' }),
    ).rejects.toThrow(/employeeId/);
    expect(client.records).toHaveLength(0);
  });

  it('throws on a whitespace-only employeeId', async () => {
    const client = makeLaborStubClient({});
    await expect(
      loadPayrollPeriod(client, { ...week, employees: [hourly('e1')], employeeId: '   ' }),
    ).rejects.toThrow(/employeeId must be undefined or a non-empty string/);
    expect(client.records).toHaveLength(0);
  });

  it('pages the seven source reads with keyset pages ordered by (key, id)', async () => {
    const client = makeLaborStubClient({
      tip_splits: [{ id: 's1', restaurant_id: REST, status: 'approved', split_date: '2026-03-03', total_amount: 500 }],
    });
    await loadPayrollPeriod(client, { ...week, employees: [hourly('e1')] });

    for (const table of PAGED_TABLES) {
      const [record] = client.recordsFor(table);
      expect(record, table).toBeDefined();
      expect(record.range, table).toEqual([0, 999]);
      expect(record.orders[record.orders.length - 1], table).toEqual(['id', { ascending: true }]);
    }
    expect(client.recordsFor('time_punches')[0].orders).toEqual([
      ['punch_time', { ascending: true }],
      ['id', { ascending: true }],
    ]);
    // overtime_rules is one row, not paged.
    expect(client.recordsFor('overtime_rules')[0].single).toBe(true);
  });

  it('names the punch columns and gives each read its window', async () => {
    const client = makeLaborStubClient({});
    await loadPayrollPeriod(client, { ...week, employees: [hourly('e1')] });

    const [punches] = client.recordsFor('time_punches');
    expect(punches.select).toBe(
      'id, employee_id, restaurant_id, punch_time, punch_type, created_at, updated_at, shift_id, notes, photo_path, device_info, location, created_by, modified_by',
    );
    // Chicago Mon Mar 2 00:00 CST to Sun Mar 8 23:59:59.999 CDT, +/- 18 h.
    expect(filterValue(punches, 'gte', 'punch_time')).toBe('2026-03-01T12:00:00.000Z');
    expect(filterValue(punches, 'lte', 'punch_time')).toBe('2026-03-09T22:59:59.999Z');

    // Per-job payments: the same named columns as loadPeriodLaborCost.
    expect(client.recordsFor('daily_labor_allocations')[0].select).toBe(
      'id, employee_id, date, allocated_cost, notes',
    );

    const dayColumns: Array<[string, string]> = [
      ['tip_splits', 'split_date'],
      ['daily_labor_allocations', 'date'],
      ['employee_tips', 'tip_date'],
      ['tip_payouts', 'payout_date'],
      ['overtime_adjustments', 'punch_date'],
    ];
    for (const [table, column] of dayColumns) {
      const [record] = client.recordsFor(table);
      expect(filterValue(record, 'gte', column), table).toBe('2026-03-02');
      expect(filterValue(record, 'lte', column), table).toBe('2026-03-08');
    }
    // No split, so no tip_split_items read (an empty in() fails on PostgREST).
    expect(client.recordsFor('tip_split_items')).toHaveLength(0);
  });

  it('reads tip_split_items in chunks of split ids and keyset pages the splits', async () => {
    const splits = Array.from({ length: 1150 }, (_, i) => ({
      id: `s${String(i).padStart(5, '0')}`,
      restaurant_id: REST,
      status: 'approved',
      split_date: '2026-03-03',
      total_amount: 0,
    }));
    const client = makeLaborStubClient({ tip_splits: splits });
    await loadPayrollPeriod(client, { ...week, employees: [hourly('e1')] });

    const splitPages = client.recordsFor('tip_splits');
    expect(splitPages).toHaveLength(2);
    // A keyset on id alone uses gt, not the (key, id) or() cursor.
    expect(splitPages[1].or).toBeNull();
    expect(filterValue(splitPages[1], 'gt', 'id')).toBe('s00999');

    const itemReads = client.recordsFor('tip_split_items');
    expect(itemReads).toHaveLength(Math.ceil(1150 / TIP_SPLIT_ID_CHUNK));
    const ids = itemReads.flatMap((r) => filterValue(r, 'in', 'tip_split_id') as string[]);
    expect(ids).toEqual(splits.map((s) => s.id));
    expect(Math.max(...itemReads.map((r) => (filterValue(r, 'in', 'tip_split_id') as string[]).length))).toBe(
      TIP_SPLIT_ID_CHUNK,
    );
  });

  it('returns capped when a read hits the maxPages cap', async () => {
    let n = 0;
    const client = makeLaborStubClient({
      employee_tips: () =>
        Array.from({ length: 1000 }, () => {
          n += 1;
          return { id: `t${String(n).padStart(6, '0')}`, employee_id: 'e1', tip_amount: 0, tip_date: '2026-03-03' };
        }),
    });
    const { capped } = await loadPayrollPeriod(client, { ...week, employees: [hourly('e1')] });
    expect(capped).toBe(true);
    expect(client.recordsFor('employee_tips')).toHaveLength(20);

    const clean = await loadPayrollPeriod(makeLaborStubClient({}), { ...week, employees: [hourly('e1')] });
    expect(clean.capped).toBe(false);
  });

  it('scopes the per-employee reads to employeeId and keeps tip_splits and overtime_rules restaurant-wide', async () => {
    const client = makeLaborStubClient({
      tip_splits: [{ id: 's1', restaurant_id: REST, status: 'approved', split_date: '2026-03-03', total_amount: 500 }],
    });
    await loadPayrollPeriod(client, { ...week, employees: [hourly('e1')], employeeId: 'e1' });

    for (const table of PAGED_TABLES.filter((t) => t !== 'tip_splits')) {
      expect(filterValue(client.recordsFor(table)[0], 'eq', 'employee_id'), table).toBe('e1');
    }
    expect(filterValue(client.recordsFor('tip_splits')[0], 'eq', 'employee_id')).toBeUndefined();
    expect(filterValue(client.recordsFor('overtime_rules')[0], 'eq', 'employee_id')).toBeUndefined();
  });

  it('computes pay, tips owed and per-job payments from the rows', async () => {
    const client = makeLaborStubClient({
      time_punches: [
        punch('p1', 'e1', '2026-03-03T15:00:00.000Z', 'clock_in'), // Tue 09:00 CST
        punch('p2', 'e1', '2026-03-03T23:00:00.000Z', 'clock_out'), // Tue 17:00 CST
      ],
      tip_splits: [{ id: 's1', restaurant_id: REST, status: 'approved', split_date: '2026-03-03', total_amount: 1000 }],
      tip_split_items: [
        { id: 'i1', employee_id: 'e1', amount: 1000, tip_split_id: 's1', tip_splits: { split_date: '2026-03-03' } },
      ],
      employee_tips: [
        // Same day as the split: the split wins (no double count).
        { id: 'd1', restaurant_id: REST, employee_id: 'e1', tip_amount: 700, tip_date: '2026-03-03' },
        { id: 'd2', restaurant_id: REST, employee_id: 'e1', tip_amount: 300, tip_date: '2026-03-04' },
      ],
      tip_payouts: [{ id: 'o1', restaurant_id: REST, employee_id: 'e1', amount: 400, payout_date: '2026-03-05' }],
      daily_labor_allocations: [
        { id: 'j1', restaurant_id: REST, source: 'per-job', employee_id: 'c1', date: '2026-03-04', allocated_cost: 5000, notes: 'Deep clean' },
      ],
    });
    const contractor: LaborEmployee = {
      ...hourly('c1'),
      compensation_type: 'contractor',
      contractor_payment_interval: 'per-job',
      hourly_rate: 0,
    };

    const { period } = await loadPayrollPeriod(client, { ...week, employees: [hourly('e1'), contractor] });

    const e1 = period.employees.find((e) => e.employeeId === 'e1');
    expect(e1?.regularHours).toBeCloseTo(8, 6);
    expect(e1?.regularPay).toBe(16000);
    expect(e1?.totalTips).toBe(1300);
    expect(e1?.tipsPaidOut).toBe(400);
    expect(e1?.tipsOwed).toBe(900);
    const c1 = period.employees.find((e) => e.employeeId === 'c1');
    expect(c1?.manualPaymentsTotal).toBe(5000);
    expect(c1?.manualPayments).toEqual([{ id: 'j1', date: '2026-03-04', amount: 5000, description: 'Deep clean' }]);
  });

  it('logs an overtime_adjustments error and runs payroll without adjustments', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = makeLaborStubClient(
      {},
      { errorFor: (record) => (record.table === 'overtime_adjustments' ? { message: 'boom' } : null) },
    );
    const { period } = await loadPayrollPeriod(client, { ...week, employees: [hourly('e1')] });
    expect(period.employees).toHaveLength(1);
    expect(errorSpy).toHaveBeenCalledWith('Error fetching overtime adjustments:', { message: 'boom' });
  });

  it.each([
    ['America/Chicago'],
    ['Pacific/Auckland'],
  ])('pays one day of salary for one %s day on any host', async (timeZone) => {
    const { period } = await loadPayrollPeriod(makeLaborStubClient({}), {
      restaurantId: REST,
      startDay: '2026-07-22',
      endDay: '2026-07-22',
      timeZone,
      employees: [salaried('s1')],
    });
    expect(period.employees[0].salaryPay).toBe(10000);
    expect(period.startDate.getDate()).toBe(22);
    expect(period.endDate.getDate()).toBe(22);
  });
});

// Commission lines (D7). The admin load reads them with `get_commission_lines`.
interface LineInput {
  date: string;
  employeeId: string | null;
  status: 'paid' | 'unmatched' | 'excluded' | 'unknown_login';
  cents: number;
  item?: string;
  quantity?: number;
}

function commissionLine(line: LineInput) {
  return {
    business_date: line.date,
    pos_employee_id: '17',
    pos_employee_name: 'ANA',
    employee_id: line.employeeId,
    status: line.status,
    item_name: line.item ?? 'Sm Rnd Custom',
    quantity: line.quantity ?? 1,
    net_sales: 10,
    commission_cents: line.cents,
  };
}

function commissionResult(lines: LineInput[], enabled = true, unpaid = { unmatched: 0, unknownLogin: 0 }) {
  return {
    data: {
      enabled,
      focus_connected: true,
      focus_item_feed: true,
      lines: lines.map(commissionLine),
      totals: {
        paid_cents: 0,
        unmatched_cents: unpaid.unmatched,
        excluded_cents: 0,
        unknown_login_cents: unpaid.unknownLogin,
      },
    },
    error: null,
  };
}

/** Days from `start` to `end`, both included. */
function spanDays(start: string, end: string): number {
  return (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1;
}

describe('loadPayrollPeriod commissions (D7)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calls get_commission_lines for the period and pays only paid lines, grouped by employee', async () => {
    const client = makeLaborStubClient(
      {},
      {
        rpc: () =>
          commissionResult([
            { date: '2026-03-03', employeeId: 'e1', status: 'paid', cents: 1200, item: 'Sm Rnd Custom', quantity: 4 },
            { date: '2026-03-04', employeeId: 'e1', status: 'paid', cents: 300, item: 'Lg Rnd', quantity: 1 },
            { date: '2026-03-04', employeeId: 'e2', status: 'paid', cents: 500 },
            { date: '2026-03-05', employeeId: 'e2', status: 'excluded', cents: 700 },
            { date: '2026-03-05', employeeId: null, status: 'unmatched', cents: 900 },
            { date: '2026-03-05', employeeId: null, status: 'unknown_login', cents: 1100 },
          ]),
      },
    );
    const { period } = await loadPayrollPeriod(client, { ...week, employees: [hourly('e1'), hourly('e2')] });

    expect(client.rpcCalls).toEqual([
      { fn: 'get_commission_lines', args: { p_restaurant_id: REST, p_start: '2026-03-02', p_end: '2026-03-08' } },
    ]);
    const e1 = period.employees.find((e) => e.employeeId === 'e1');
    const e2 = period.employees.find((e) => e.employeeId === 'e2');
    expect(e1?.commissionPay).toBe(1500);
    expect(e1?.commissionItems).toEqual(
      expect.arrayContaining([
        { itemName: 'Sm Rnd Custom', quantity: 4, cents: 1200 },
        { itemName: 'Lg Rnd', quantity: 1, cents: 300 },
      ]),
    );
    expect(e2?.commissionPay).toBe(500);
    expect(period.totalCommission).toBe(2000);
    expect(period.commissionsEnabled).toBe(true);
  });

  it('splits a 120-day range into windows of 93 days or less and merges the lines', async () => {
    const client = makeLaborStubClient(
      {},
      {
        rpc: ({ args }) =>
          commissionResult([{ date: String(args?.p_start), employeeId: 'e1', status: 'paid', cents: 100 }]),
      },
    );
    const { period } = await loadPayrollPeriod(client, {
      restaurantId: REST,
      startDay: '2026-01-01',
      endDay: '2026-04-30',
      timeZone: CHICAGO,
      employees: [hourly('e1')],
    });

    const windows = client.rpcCalls.map((call) => [String(call.args?.p_start), String(call.args?.p_end)]);
    expect(windows.length).toBe(2);
    expect(windows[0][0]).toBe('2026-01-01');
    expect(windows[windows.length - 1][1]).toBe('2026-04-30');
    let covered = 0;
    windows.forEach(([start, end], index) => {
      expect(spanDays(start, end)).toBeLessThanOrEqual(93);
      expect(spanDays(start, end)).toBeGreaterThan(0);
      if (index > 0) expect(spanDays(windows[index - 1][1], start)).toBe(2); // the next day, no gap
      covered += spanDays(start, end);
    });
    expect(covered).toBe(120);
    expect(period.employees[0].commissionPay).toBe(200);
  });

  it('keeps an inactive employee with commission and drops one without', async () => {
    const gone = (id: string): LaborEmployee => ({
      ...hourly(id),
      status: 'inactive',
      is_active: false,
      deactivated_at: '2026-01-10T18:00:00Z',
    });
    const client = makeLaborStubClient(
      {},
      { rpc: () => commissionResult([{ date: '2026-03-03', employeeId: 'old1', status: 'paid', cents: 800 }]) },
    );
    const { period } = await loadPayrollPeriod(client, { ...week, employees: [gone('old1'), gone('old2')] });

    expect(period.employees.map((e) => e.employeeId)).toEqual(['old1']);
    expect(period.employees[0].commissionPay).toBe(800);
  });

  it('pays only the commission to an inactive employee that the commission keeps in payroll', async () => {
    // No termination_date: the salary helper would pay the whole period.
    const goneSalaried: LaborEmployee = {
      ...salaried('old1'),
      status: 'inactive',
      is_active: false,
      deactivated_at: '2026-01-10T18:00:00Z',
      termination_date: null,
    };
    const client = makeLaborStubClient(
      {},
      { rpc: () => commissionResult([{ date: '2026-03-03', employeeId: 'old1', status: 'paid', cents: 800 }]) },
    );
    const { period } = await loadPayrollPeriod(client, { ...week, employees: [goneSalaried] });

    expect(period.employees).toHaveLength(1);
    expect(period.employees[0].salaryPay).toBe(0);
    expect(period.employees[0].commissionPay).toBe(800);
    expect(period.employees[0].grossPay).toBe(800);
  });

  it.each([
    ['42501', { code: '42501', message: 'permission denied' }],
    ['PGRST202 (function not deployed yet)', { code: 'PGRST202', message: 'function not found' }],
  ])('gives an empty commission map on %s', async (_label, error) => {
    const client = makeLaborStubClient({}, { rpc: () => ({ data: null, error }) });
    const { period } = await loadPayrollPeriod(client, { ...week, employees: [hourly('e1')] });

    expect(period.employees[0].commissionPay).toBe(0);
    expect(period.totalCommission).toBe(0);
    expect(period.commissionsEnabled).toBe(false);
  });

  it.each([
    ['22023', { code: '22023', message: 'range too long' }],
    ['a timeout', { code: '57014', message: 'canceling statement due to statement timeout' }],
    ['a network error', { message: 'TypeError: Failed to fetch' }],
  ])('throws on %s', async (_label, error) => {
    const client = makeLaborStubClient({}, { rpc: () => ({ data: null, error }) });
    await expect(loadPayrollPeriod(client, { ...week, employees: [hourly('e1')] })).rejects.toBeTruthy();
  });

  it('sums the unmatched and unknown-login cents of every window into unpaidCommissionCents', async () => {
    const client = makeLaborStubClient({}, { rpc: () => commissionResult([], true, { unmatched: 700, unknownLogin: 50 }) });
    const { period } = await loadPayrollPeriod(client, {
      restaurantId: REST,
      startDay: '2026-01-01',
      endDay: '2026-04-30',
      timeZone: CHICAGO,
      employees: [hourly('e1')],
    });

    expect(client.rpcCalls.length).toBe(2);
    expect(period.unpaidCommissionCents).toBe(1500);
  });

  it('sets commissionsEnabled from the RPC when no line is paid', async () => {
    const client = makeLaborStubClient({}, { rpc: () => commissionResult([], true) });
    const { period } = await loadPayrollPeriod(client, { ...week, employees: [hourly('e1')] });

    expect(period.commissionsEnabled).toBe(true);
    expect(period.totalCommission).toBe(0);
  });

  it('skips the RPC on a self-scoped load', async () => {
    const client = makeLaborStubClient(
      {},
      { rpc: () => commissionResult([{ date: '2026-03-03', employeeId: 'e1', status: 'paid', cents: 800 }]) },
    );
    const { period } = await loadPayrollPeriod(client, { ...week, employees: [hourly('e1')], employeeId: 'e1' });

    expect(client.rpcCalls).toHaveLength(0);
    expect(period.employees[0].commissionPay).toBe(0);
    expect(period.commissionsEnabled).toBe(false);
  });
});

describe('fetchCommissionWindows', () => {
  const enabledResponse = { data: { enabled: true }, error: null };

  it('runs at most COMMISSION_WINDOW_CONCURRENCY windows at one time for a long range', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const calls: string[] = [];
    const responses = await fetchCommissionWindows('1990-01-01', '2026-12-31', async (start) => {
      calls.push(start);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 0));
      inFlight -= 1;
      return enabledResponse;
    });

    expect(calls.length).toBeGreaterThan(100);
    expect(responses).toHaveLength(calls.length);
    expect(maxInFlight).toBeLessThanOrEqual(COMMISSION_WINDOW_CONCURRENCY);
    expect(calls[0]).toBe('1990-01-01');
  });

  it('stops after the first window when the restaurant has no rules', async () => {
    const fetchWindow = vi.fn(async () => ({ data: { enabled: false }, error: null }));
    const responses = await fetchCommissionWindows('2026-01-01', '2026-12-31', fetchWindow);

    expect(fetchWindow).toHaveBeenCalledTimes(1);
    expect(responses).toHaveLength(1);
  });

  it('stops after the first window with an error', async () => {
    const fetchWindow = vi.fn(async () => ({ data: null, error: { code: '57014' } }));
    const responses = await fetchCommissionWindows('2026-01-01', '2026-12-31', fetchWindow);

    expect(fetchWindow).toHaveBeenCalledTimes(1);
    expect(responses[0].error).toEqual({ code: '57014' });
  });

  it('starts the next window when one call ends, while a slow call still runs', async () => {
    const started: string[] = [];
    let releaseSlow: () => void = () => {};
    const slow = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    // 2026-01-01..2026-12-31 is 4 windows: the first, then 3 in the pool.
    const fetchWindow = vi.fn(async (start: string) => {
      started.push(start);
      if (started.length === 2) await slow;
      if (started.length === 4) releaseSlow();
      return enabledResponse;
    });
    const responses = await fetchCommissionWindows('2026-01-01', '2026-12-31', fetchWindow);

    expect(fetchWindow).toHaveBeenCalledTimes(4);
    expect(responses).toHaveLength(4);
  });

  it('gives the responses in window order when the calls end out of order', async () => {
    const fetchWindow = vi.fn(async (start: string) => {
      // The second window is the slowest.
      if (start === '2026-04-04') await new Promise((resolve) => setTimeout(resolve, 5));
      return { data: { enabled: true, start }, error: null };
    });
    const responses = await fetchCommissionWindows('2026-01-01', '2026-12-31', fetchWindow);

    expect(responses.map((response) => response.data.start)).toEqual([
      '2026-01-01',
      '2026-04-04',
      '2026-07-06',
      '2026-10-07',
    ]);
  });

  it('starts no new window after an error', async () => {
    let call = 0;
    const fetchWindow = vi.fn(async () => {
      call += 1;
      return call === 2 ? { data: null, error: { code: '57014' } } : enabledResponse;
    });
    const responses = await fetchCommissionWindows('2020-01-01', '2026-12-31', fetchWindow);

    expect(fetchWindow).toHaveBeenCalledTimes(1 + COMMISSION_WINDOW_CONCURRENCY);
    expect(responses.some((response) => response.error)).toBe(true);
  });
});
