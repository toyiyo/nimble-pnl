import { describe, it, expect } from 'vitest';
import {
  fitOverviewToLimit,
  OVERVIEW_TEXT_LIMIT,
  groupShiftsByRestaurantDay,
  scheduleOverviewDays,
  scheduledCostInputs,
  type ScheduleShiftRow,
} from '../../supabase/functions/_shared/scheduleOverview';
import { compactConflictsToFit } from '../../supabase/functions/_shared/shiftConflictFlags';
import { MAX_TOOL_TEXT_CHARS } from '../../supabase/functions/_shared/mcpHandler';
import { calculateDateRange, toLocalYMD } from '../../supabase/functions/_shared/restaurantDate';
import { calculateScheduledLaborCost } from '../../supabase/functions/_shared/laborCalculations';

describe('groupShiftsByRestaurantDay', () => {
  it('groups a shift at 21:00 CDT (crosses to the next UTC day) under the Chicago day', () => {
    const shifts = [
      {
        id: 's1',
        start_time: '2026-09-26T02:00:00Z',
        end_time: '2026-09-26T06:00:00Z',
        status: 'published',
        position: 'Server',
        employee: { name: 'Ana', position: 'Server' },
      },
    ];
    const byDate = groupShiftsByRestaurantDay(shifts, 'America/Chicago');
    expect(Object.keys(byDate)).toEqual(['2026-09-25']);
  });

  it('groups a shift at 22:00 CDT under the Chicago day', () => {
    const shifts = [
      {
        id: 's2',
        start_time: '2026-09-27T03:00:00Z',
        end_time: '2026-09-27T07:00:00Z',
        status: 'published',
        position: 'Cook',
        employee: { name: 'Bo', position: 'Cook' },
      },
    ];
    const byDate = groupShiftsByRestaurantDay(shifts, 'America/Chicago');
    expect(Object.keys(byDate)).toEqual(['2026-09-26']);
  });

  it('groups the same instant under the UTC day for a UTC restaurant', () => {
    const shifts = [
      {
        id: 's3',
        start_time: '2026-09-26T02:00:00Z',
        end_time: '2026-09-26T06:00:00Z',
        status: 'published',
        position: 'Server',
        employee: { name: 'Ana', position: 'Server' },
      },
    ];
    const byDate = groupShiftsByRestaurantDay(shifts, 'UTC');
    expect(Object.keys(byDate)).toEqual(['2026-09-26']);
  });

  it('gives the exact row shape and keeps the query order within each day', () => {
    const shifts = [
      {
        id: 's1',
        start_time: '2026-09-26T02:00:00Z',
        end_time: '2026-09-26T06:00:00Z',
        status: 'published',
        position: 'Server',
        employee: { name: 'Ana', position: 'Server' },
      },
      {
        id: 's4',
        start_time: '2026-09-26T04:00:00Z',
        end_time: '2026-09-26T08:00:00Z',
        status: 'draft',
        position: null,
        employee: { name: 'Cy', position: 'Host' },
      },
    ];
    const byDate = groupShiftsByRestaurantDay(shifts, 'America/Chicago');
    expect(byDate['2026-09-25']).toEqual([
      {
        id: 's1',
        employee_name: 'Ana',
        position: 'Server',
        start_time: '2026-09-26T02:00:00Z',
        end_time: '2026-09-26T06:00:00Z',
        start_time_local: '2026-09-25T21:00:00-05:00',
        end_time_local: '2026-09-26T01:00:00-05:00',
        tz: 'America/Chicago',
        status: 'published',
        position_mismatch: false,
      },
      {
        id: 's4',
        employee_name: 'Cy',
        position: 'Host',
        start_time: '2026-09-26T04:00:00Z',
        end_time: '2026-09-26T08:00:00Z',
        start_time_local: '2026-09-25T23:00:00-05:00',
        end_time_local: '2026-09-26T03:00:00-05:00',
        tz: 'America/Chicago',
        status: 'draft',
        position_mismatch: false,
      },
    ]);
  });

  it('falls back to Unknown employee_name when a shift has no employee, like the current executor', () => {
    const shifts = [
      {
        id: 's5',
        start_time: '2026-09-26T02:00:00Z',
        end_time: '2026-09-26T06:00:00Z',
        status: 'published',
        position: 'Server',
        employee: null,
      },
    ];
    const byDate = groupShiftsByRestaurantDay(shifts, 'America/Chicago');
    expect(byDate['2026-09-25'][0].employee_name).toBe('Unknown');
  });
});

describe('scheduleOverviewDays', () => {
  it("gives today..+7 for period 'week', using the Chicago wall clock", () => {
    const now = new Date(2026, 8, 25, 21, 0, 0); // wall clock: 2026-09-25 21:00
    const { startDateStr, endDateStr } = scheduleOverviewDays('week', undefined, undefined, now);
    expect(startDateStr).toBe('2026-09-25');
    expect(endDateStr).toBe('2026-10-02');
  });

  it("gives today..+1 month for period 'month'", () => {
    const now = new Date(2026, 8, 25, 21, 0, 0);
    const { startDateStr, endDateStr } = scheduleOverviewDays('month', undefined, undefined, now);
    expect(startDateStr).toBe('2026-09-25');
    expect(endDateStr).toBe('2026-10-25');
  });

  it("clamps period 'month' to the target month's last day (Jan 31 -> Feb 28)", () => {
    const now = new Date(2026, 0, 31, 21, 0, 0); // wall clock: 2026-01-31 21:00
    const { startDateStr, endDateStr } = scheduleOverviewDays('month', undefined, undefined, now);
    expect(startDateStr).toBe('2026-01-31');
    expect(endDateStr).toBe('2026-02-28');
  });

  it("gives the same days as calculateDateRange for period 'custom'", () => {
    const now = new Date(2026, 8, 25, 21, 0, 0);
    const expected = calculateDateRange('custom', '2026-09-01', '2026-09-07', now);
    const { startDateStr, endDateStr } = scheduleOverviewDays('custom', '2026-09-01', '2026-09-07', now);
    expect(startDateStr).toBe(expected.startDateStr);
    expect(endDateStr).toBe(expected.endDateStr);
  });
});

describe('scheduledCostInputs', () => {
  // A Chicago week: 2026-09-25 (Fri) .. 2026-10-02 (Fri), 8 restaurant days.
  const salaryEmployee = {
    id: 'sal-1',
    name: 'Sal',
    position: 'Manager',
    status: 'active',
    hire_date: '2024-01-01',
    compensation_type: 'salary',
    salary_amount: 70000, // $700/week in cents = $100/day
    pay_period_type: 'weekly',
  };
  const hourlyEmployee = {
    id: 'hr-1',
    name: 'Ana',
    position: 'Server',
    status: 'active',
    hire_date: '2024-01-01',
    compensation_type: 'hourly',
    hourly_rate: 1500, // $15/hr in cents
  };

  it('gives start and end Dates whose local fields are the restaurant days', () => {
    const { startDate, endDate } = scheduledCostInputs([], '2026-09-25', '2026-10-02', 'America/Chicago');
    expect(toLocalYMD(startDate)).toBe('2026-09-25');
    expect(toLocalYMD(endDate)).toBe('2026-10-02');
  });

  it('moves each shift start to the restaurant wall clock and keeps its length', () => {
    const { shiftData } = scheduledCostInputs(
      [{ employee_id: 'hr-1', start_time: '2026-10-03T02:00:00Z', end_time: '2026-10-03T06:30:00Z', break_duration: 30 }],
      '2026-09-25',
      '2026-10-02',
      'America/Chicago'
    );
    const start = new Date(shiftData[0].start_time);
    const end = new Date(shiftData[0].end_time);
    // Fri 2026-10-02 21:00 CDT
    expect(toLocalYMD(start)).toBe('2026-10-02');
    expect(start.getHours()).toBe(21);
    expect(end.getTime() - start.getTime()).toBe(4.5 * 3_600_000);
    expect(shiftData[0].break_duration).toBe(30);
    expect(shiftData[0].employee_id).toBe('hr-1');
  });

  it('keeps the cost engine on exactly the restaurant days', () => {
    const { shiftData, startDate, endDate } = scheduledCostInputs(
      [{ employee_id: 'hr-1', start_time: '2026-10-03T02:00:00Z', end_time: '2026-10-03T06:00:00Z', break_duration: 0 }],
      '2026-09-25',
      '2026-10-02',
      'America/Chicago'
    );
    const { dailyCosts, breakdown } = calculateScheduledLaborCost(
      shiftData,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      [salaryEmployee, hourlyEmployee] as any,
      startDate,
      endDate
    );
    expect(dailyCosts.map((d) => d.date)).toEqual([
      '2026-09-25', '2026-09-26', '2026-09-27', '2026-09-28',
      '2026-09-29', '2026-09-30', '2026-10-01', '2026-10-02',
    ]);
    // The Friday-night shift on the last day counts: 4 h x $15.
    expect(breakdown.hourly.hours).toBeCloseTo(4, 6);
    expect(breakdown.hourly.cost).toBeCloseTo(60, 6);
    expect(breakdown.salary.daysScheduled).toBe(8);
  });
});

describe('groupShiftsByRestaurantDay local time and position flags', () => {
  const base = {
    id: 's1',
    start_time: '2026-12-05T23:00:00Z',
    end_time: '2026-12-06T05:00:00Z',
    status: 'scheduled',
  };

  it('adds the local times and the tz to each row, and keeps the UTC times', () => {
    const byDate = groupShiftsByRestaurantDay(
      [{ ...base, position: 'Server', employee: { name: 'Ana', position: 'Server' } }],
      'America/Chicago',
    );
    expect(byDate['2026-12-05'][0]).toMatchObject({
      start_time: '2026-12-05T23:00:00Z',
      end_time: '2026-12-06T05:00:00Z',
      start_time_local: '2026-12-05T17:00:00-06:00',
      end_time_local: '2026-12-05T23:00:00-06:00',
      tz: 'America/Chicago',
      position_mismatch: false,
    });
    expect(byDate['2026-12-05'][0]).not.toHaveProperty('shift_position');
  });

  it('flags a shift position that differs from the employee position, with both values', () => {
    const byDate = groupShiftsByRestaurantDay(
      [{ ...base, position: 'Bartender', employee: { name: 'Ana', position: 'Server' } }],
      'America/Chicago',
    );
    expect(byDate['2026-12-05'][0]).toMatchObject({
      position: 'Bartender',
      position_mismatch: true,
      shift_position: 'Bartender',
      employee_position: 'Server',
    });
  });

  it('does not flag a shift with no position, and keeps the employee position fallback', () => {
    const byDate = groupShiftsByRestaurantDay(
      [{ ...base, position: null, employee: { name: 'Ana', position: 'Server' } }],
      'America/Chicago',
    );
    expect(byDate['2026-12-05'][0]).toMatchObject({ position: 'Server', position_mismatch: false });
  });
});

describe('fitOverviewToLimit', () => {
  const LIMIT = OVERVIEW_TEXT_LIMIT;

  /**
   * A ScheduleShiftRow plus the 4 local-time fields that the open scheduling-read
   * work adds to each row. The larger row is the stricter case for the limit.
   */
  type FixtureRow = ScheduleShiftRow & {
    start_time_local: string;
    end_time_local: string;
    tz: string;
    position_mismatch: boolean;
  };

  const shiftRow = (day: string, i: number): FixtureRow => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    employee_name: `Employee ${i}`,
    position: 'Server',
    start_time: `${day}T15:00:00+00:00`,
    end_time: `${day}T23:00:00+00:00`,
    start_time_local: `${day}T10:00:00`,
    end_time_local: `${day}T18:00:00`,
    tz: 'America/Chicago',
    position_mismatch: false,
    status: 'scheduled',
    conflicts: [{ type: 'availability', rule: 'grid', message: 'Employee is not available at this time' }],
  });

  const overview = (shiftsByDate: Record<string, unknown[]>) => ({
    period: 'month',
    start_date: '2026-10-01',
    end_date: '2026-10-30',
    total_shifts: Object.values(shiftsByDate).reduce((n, list) => n + list.length, 0),
    shifts_by_date: shiftsByDate,
    conflicted_shift_count: 0,
    projected_labor_costs: null as unknown,
  });

  const dayKey = (d: number) => `2026-10-${String(d).padStart(2, '0')}`;

  /** Days in the given order, with `perDay` shifts each. */
  const daysOf = (dayNumbers: number[], perDay: number) => {
    const byDate: Record<string, unknown[]> = {};
    let i = 0;
    for (const d of dayNumbers) byDate[dayKey(d)] = Array.from({ length: perDay }, () => shiftRow(dayKey(d), i++));
    return overview(byDate);
  };

  // 300 shifts over 30 days, 10 shifts each day.
  const monthOf300 = () => daysOf(Array.from({ length: 30 }, (_, k) => k + 1), 10);

  const size = (value: unknown) => JSON.stringify(value).length;
  const ids = (rows: unknown[]) => rows.map((r) => (r as { id: string }).id);
  /** The JSON size of one day of rows after the conflict messages are deleted. */
  const compactDaySize = (data: { shifts_by_date: Record<string, unknown[]> }, day: string) =>
    size(compactConflictsToFit(data, 0).shifts_by_date[day]);
  // More than the JSON of the fields other than the rows (about 500 characters).
  const OTHER_FIELDS_MARGIN = 1500;

  it('keeps 300 shifts as valid JSON below the limit and tells the reader what it cut', () => {
    const data = monthOf300();
    expect(size(data)).toBeGreaterThan(LIMIT);

    const out = fitOverviewToLimit(data, LIMIT);
    const text = JSON.stringify(out);
    expect(text.length).toBeLessThan(LIMIT);
    const parsed = JSON.parse(text);

    expect(parsed.truncated).toBe(true);
    expect(parsed.conflict_messages_omitted).toBe(true);
    expect(parsed.total_shifts).toBe(300);
    expect(parsed.shifts_shown + parsed.shifts_omitted).toBe(300);
    expect(parsed.shifts_omitted).toBeGreaterThan(0);

    // The first days in date order, each one complete.
    const days = Object.keys(parsed.shifts_by_date);
    expect(days).toEqual(Object.keys(data.shifts_by_date).slice(0, days.length));
    for (const day of days) expect(parsed.shifts_by_date[day]).toHaveLength(10);
    expect(parsed.shifts_shown).toBe(days.length * 10);
    expect(parsed.next_start_date).toBe(Object.keys(data.shifts_by_date)[days.length]);
    expect(parsed.truncation_hint).toMatch(/period 'custom'/);
    expect(parsed).not.toHaveProperty('partial_day');
    expect(parsed).not.toHaveProperty('omitted_fields');
  });

  it('keeps the largest count of whole days: one more day does not fit', () => {
    const data = monthOf300();
    const out = fitOverviewToLimit(data, LIMIT);
    const shownDays = Object.keys(out.shifts_by_date);
    const nextDay = out.next_start_date as string;

    // Add the next day by hand, with its rows in the compact form, and keep the same fields.
    const compactNext = compactConflictsToFit(data, 0).shifts_by_date[nextDay];
    const oneMore = {
      ...out,
      shifts_by_date: { ...out.shifts_by_date, [nextDay]: compactNext },
      shifts_shown: out.shifts_shown! + compactNext.length,
      shifts_omitted: out.shifts_omitted! - compactNext.length,
      next_start_date: dayKey(shownDays.length + 2),
    };
    expect(size(oneMore)).toBeGreaterThanOrEqual(LIMIT);
  });

  describe('the limit boundary', () => {
    it('returns the same object when the JSON is one character below the limit', () => {
      const data = monthOf300();
      expect(fitOverviewToLimit(data, size(data) + 1)).toBe(data);
    });

    it('cuts when the JSON length is equal to the limit', () => {
      const data = monthOf300();
      const limit = size(data);
      const out = fitOverviewToLimit(data, limit);
      expect(out).not.toBe(data);
      expect(size(out)).toBeLessThan(limit);
    });

    it('drops one day when the limit is equal to the size of the k-day result', () => {
      const data = monthOf300();
      const tenDays = fitOverviewToLimit(data, LIMIT);
      const k = Object.keys(tenDays.shifts_by_date).length;
      expect(k).toBeGreaterThan(1);

      // A limit one above the k-day size keeps k days. A limit equal to it keeps k - 1 days.
      expect(Object.keys(fitOverviewToLimit(data, size(tenDays) + 1).shifts_by_date)).toHaveLength(k);
      const fewer = fitOverviewToLimit(data, size(tenDays));
      expect(Object.keys(fewer.shifts_by_date)).toHaveLength(k - 1);
      expect(size(fewer)).toBeLessThan(size(tenDays));
    });
  });

  it('shows the earliest days when the days arrive out of order with gaps', () => {
    // Days 9, 2, 5, 1 in that order. The limit holds 2 days of rows but not 3.
    const data = daysOf([9, 2, 5, 1], 40);
    const limit = Math.round(2.5 * compactDaySize(data, dayKey(1))) + OTHER_FIELDS_MARGIN;
    const out = fitOverviewToLimit(data, limit);
    expect(Object.keys(out.shifts_by_date)).toEqual([dayKey(1), dayKey(2)]);
    // next_start_date is the next day that has rows, not the next calendar day.
    expect(out.next_start_date).toBe(dayKey(5));
    expect(size(out)).toBeLessThan(limit);
  });

  it('keeps exactly one whole day when only one day fits', () => {
    // The limit holds 1 day of rows but not 2.
    const data = daysOf([1, 2, 3], 40);
    const out = fitOverviewToLimit(data, Math.round(1.5 * compactDaySize(data, dayKey(1))) + OTHER_FIELDS_MARGIN);
    expect(Object.keys(out.shifts_by_date)).toEqual([dayKey(1)]);
    expect(out.shifts_by_date[dayKey(1)]).toHaveLength(40);
    expect(out).not.toHaveProperty('partial_day');
    expect(out.next_start_date).toBe(dayKey(2));
  });

  it('returns the same object when the data fits', () => {
    const data = overview({ [dayKey(1)]: [shiftRow(dayKey(1), 0)] });
    expect(fitOverviewToLimit(data, LIMIT)).toBe(data);
  });

  it('does not cut rows when the data fits after the conflict messages are deleted', () => {
    const data = overview({ [dayKey(1)]: [shiftRow(dayKey(1), 0)] });
    const out = fitOverviewToLimit(data, size(data) - 10);
    expect(out.conflict_messages_omitted).toBe(true);
    expect(out).not.toHaveProperty('truncated');
    expect(out.shifts_by_date[dayKey(1)]).toHaveLength(1);
  });

  it('keeps the first rows of the first day when that day alone is over the limit, and points to the next day', () => {
    const day = dayKey(1);
    const next = dayKey(2);
    const firstDay = Array.from({ length: 300 }, (_, i) => shiftRow(day, i));
    const data = overview({ [day]: firstDay, [next]: [shiftRow(next, 300)] });
    const out = fitOverviewToLimit(data, LIMIT);
    expect(size(out)).toBeLessThan(LIMIT);
    expect(out.truncated).toBe(true);
    expect(out.partial_day).toBe(day);
    expect(out.shifts_shown).toBeGreaterThan(0);
    // The rows shown are the first rows of the day, in order.
    expect(ids(out.shifts_by_date[day])).toEqual(ids(firstDay.slice(0, out.shifts_shown)));
    expect(out.shifts_by_date).not.toHaveProperty(next);
    expect(out.shifts_shown! + out.shifts_omitted!).toBe(301);
    // A caller that follows the hint does not get the same partial day again.
    expect(out.next_start_date).toBe(next);
    expect(out.truncation_hint).toMatch(/partial_day/);
    expect(out.truncation_hint).toMatch(/next_start_date/);
  });

  it('gives no next_start_date and a hint without it when the partial day is the last day', () => {
    const day = dayKey(1);
    const firstDay = Array.from({ length: 300 }, (_, i) => shiftRow(day, i));
    const out = fitOverviewToLimit(overview({ [day]: firstDay }), LIMIT);
    expect(out.partial_day).toBe(day);
    expect(out.shifts_shown).toBeGreaterThan(0);
    expect(ids(out.shifts_by_date[day])).toEqual(ids(firstDay.slice(0, out.shifts_shown)));
    expect(size(out)).toBeLessThan(LIMIT);
    expect(out).not.toHaveProperty('next_start_date');
    expect(out.truncation_hint).not.toMatch(/next_start_date/);
    expect(out.truncation_hint).toMatch(/No later day/);
  });

  it('gives valid JSON below the limit with no rows and no next_start_date when not one row fits', () => {
    const data = monthOf300();
    const out = fitOverviewToLimit(data, 700);
    const text = JSON.stringify(out);
    expect(text.length).toBeLessThan(700);
    const parsed = JSON.parse(text);
    expect(parsed.shifts_shown).toBe(0);
    expect(parsed.shifts_omitted).toBe(300);
    expect(parsed.shifts_by_date).toEqual({});
    expect(parsed).not.toHaveProperty('partial_day');
    // The same call would give the same result, so the hint asks for a shorter period.
    expect(parsed).not.toHaveProperty('next_start_date');
    expect(parsed.truncation_hint).toMatch(/shorter period/);
  });

  describe('the last guard (only the period and the counts)', () => {
    it('keeps the period, the counts and the flags, and names the deleted fields', () => {
      const data = { ...monthOf300(), projected_labor_costs: { note: 'x'.repeat(2000) } };
      const out = fitOverviewToLimit(data, 1000);
      const text = JSON.stringify(out);
      expect(text.length).toBeLessThan(1000);
      const parsed = JSON.parse(text);
      expect(parsed).not.toHaveProperty('projected_labor_costs');
      expect(parsed).toMatchObject({
        period: 'month',
        start_date: '2026-10-01',
        end_date: '2026-10-30',
        total_shifts: 300,
        conflicted_shift_count: 0,
        shifts_by_date: {},
        shifts_shown: 0,
        shifts_omitted: 300,
        truncated: true,
      });
      expect(parsed).not.toHaveProperty('next_start_date');
      expect(parsed.omitted_fields).toEqual(['projected_labor_costs']);
      expect(parsed.truncation_hint).toMatch(/shorter period/);
    });

    it('keeps a small pay_hidden', () => {
      const payHidden = { reason: 'no view:pay_rates' };
      const data = { ...monthOf300(), pay_hidden: payHidden, projected_labor_costs: { note: 'x'.repeat(2000) } };
      const out = fitOverviewToLimit(data, 1000);
      expect(out.pay_hidden).toEqual(payHidden);
      expect(out.omitted_fields).toEqual(['projected_labor_costs']);
    });

    it('deletes pay_hidden only when the result is still too large, and names it', () => {
      const data = { ...overview({}), pay_hidden: { reason: 'x'.repeat(2000) } };
      const out = fitOverviewToLimit(data, 1000);
      expect(size(out)).toBeLessThan(1000);
      expect(out).not.toHaveProperty('pay_hidden');
      expect(out.omitted_fields).toContain('pay_hidden');
      expect(out).toMatchObject({ truncated: true, shifts_shown: 0, shifts_omitted: 0, period: 'month' });
    });
  });

  it('leaves room below MAX_TOOL_TEXT_CHARS for the evidence list', () => {
    // The evidence rows of executeGetScheduleOverview, with long counts and dates.
    const evidence = [
      { table: 'shifts', summary: '99999 scheduled shifts from 2026-10-01 to 2026-12-31' },
      { table: 'shifts', summary: '99999 shifts with conflicts' },
    ];
    expect(OVERVIEW_TEXT_LIMIT + size({ ok: true, evidence })).toBeLessThan(MAX_TOOL_TEXT_CHARS);
  });
});
