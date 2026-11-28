import { describe, it, expect } from 'vitest';
import { fitOverviewToLimit, OVERVIEW_TEXT_LIMIT, groupShiftsByRestaurantDay, scheduleOverviewDays, scheduledCostInputs } from '../../supabase/functions/_shared/scheduleOverview';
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
  // The size of one day of rows (10 rows of about 260 characters) after the conflict messages are deleted.
  const ONE_DAY_UPPER_BOUND = 10 * 400;

  // A row with the local-time fields (about 340 characters).
  const shiftRow = (day: string, i: number) => ({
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
    conflicts: [{ type: 'availability' as const, rule: 'grid' as const, message: 'Employee is not available at this time' }],
  });

  const overview = (shiftsByDate: Record<string, unknown[]>) => ({
    period: 'month',
    start_date: '2026-10-01',
    end_date: '2026-10-30',
    total_shifts: Object.values(shiftsByDate).reduce((n, list) => n + list.length, 0),
    shifts_by_date: shiftsByDate,
    conflicted_shift_count: 0,
    projected_labor_costs: null,
  });

  // 300 shifts over 30 days, 10 shifts each day.
  const monthOf300 = () => {
    const byDate: Record<string, unknown[]> = {};
    let i = 0;
    for (let d = 1; d <= 30; d++) {
      const day = `2026-10-${String(d).padStart(2, '0')}`;
      byDate[day] = Array.from({ length: 10 }, () => shiftRow(day, i++));
    }
    return overview(byDate);
  };

  it('keeps 300 shifts as valid JSON below the limit and tells the reader what it cut', () => {
    const data = monthOf300();
    expect(JSON.stringify(data).length).toBeGreaterThan(LIMIT);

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
    expect(parsed.truncation_hint).toMatch(/custom/);
  });

  it('uses most of the space (no large gap below the limit)', () => {
    const out = fitOverviewToLimit(monthOf300(), LIMIT);
    // One more day does not fit, so the gap is less than one day of rows.
    expect(JSON.stringify(out).length).toBeGreaterThan(LIMIT - ONE_DAY_UPPER_BOUND);
  });

  it('returns the same object when the data fits', () => {
    const data = overview({ '2026-10-01': [shiftRow('2026-10-01', 0)] });
    expect(fitOverviewToLimit(data, LIMIT)).toBe(data);
  });

  it('does not cut rows when the data fits after the conflict messages are deleted', () => {
    const data = overview({ '2026-10-01': [shiftRow('2026-10-01', 0)] });
    const full = JSON.stringify(data).length;
    const out = fitOverviewToLimit(data, full - 10);
    expect(out.conflict_messages_omitted).toBe(true);
    expect(out).not.toHaveProperty('truncated');
    expect(out.shifts_by_date['2026-10-01']).toHaveLength(1);
  });

  it('keeps part of the first day when that day alone is over the limit, and points to the next day', () => {
    const day = '2026-10-01';
    const next = '2026-10-02';
    const data = overview({
      [day]: Array.from({ length: 300 }, (_, i) => shiftRow(day, i)),
      [next]: [shiftRow(next, 300)],
    });
    const out = fitOverviewToLimit(data, LIMIT);
    expect(JSON.stringify(out).length).toBeLessThan(LIMIT);
    expect(out.truncated).toBe(true);
    expect(out.partial_day).toBe(day);
    expect(out.shifts_by_date[day].length).toBe(out.shifts_shown);
    expect(out.shifts_by_date).not.toHaveProperty(next);
    expect(out.shifts_shown).toBeGreaterThan(0);
    expect(out.shifts_shown + out.shifts_omitted).toBe(301);
    // A caller that follows the hint does not get the same partial day again.
    expect(out.next_start_date).toBe(next);
    expect(out.truncation_hint).toMatch(/partial_day/);
  });

  it('gives no next_start_date when the partial day is the last day', () => {
    const day = '2026-10-01';
    const data = overview({ [day]: Array.from({ length: 300 }, (_, i) => shiftRow(day, i)) });
    const out = fitOverviewToLimit(data, LIMIT);
    expect(out.partial_day).toBe(day);
    expect(out).not.toHaveProperty('next_start_date');
  });

  it('gives valid JSON below the limit with no rows when not one row fits', () => {
    const data = monthOf300();
    const out = fitOverviewToLimit(data, 700);
    const text = JSON.stringify(out);
    expect(text.length).toBeLessThan(700);
    const parsed = JSON.parse(text);
    expect(parsed.shifts_shown).toBe(0);
    expect(parsed.shifts_omitted).toBe(300);
    expect(parsed.shifts_by_date).toEqual({});
    expect(parsed).not.toHaveProperty('partial_day');
    expect(parsed.next_start_date).toBe('2026-10-01');
  });

  it('keeps the result below the limit when there are no rows and the other fields are too large', () => {
    const data = { ...overview({}), pay_hidden: { reason: 'x'.repeat(2000) } };
    const out = fitOverviewToLimit(data, 1000);
    expect(JSON.stringify(out).length).toBeLessThan(1000);
    expect(out).toMatchObject({ truncated: true, shifts_shown: 0, shifts_omitted: 0 });
  });

  it('keeps only the period and the counts when the other fields alone are over the limit', () => {
    const data = { ...monthOf300(), projected_labor_costs: { note: 'x'.repeat(2000) } };
    const out = fitOverviewToLimit(data, 1000);
    const text = JSON.stringify(out);
    expect(text.length).toBeLessThan(1000);
    const parsed = JSON.parse(text);
    expect(parsed).not.toHaveProperty('projected_labor_costs');
    expect(parsed).toMatchObject({
      total_shifts: 300, conflicted_shift_count: 0, shifts_shown: 0, shifts_omitted: 300, truncated: true,
    });
  });
});
