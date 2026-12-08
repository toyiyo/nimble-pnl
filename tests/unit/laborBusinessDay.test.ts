import { describe, expect, it } from 'vitest';

import {
  calculateActualLaborCost,
  calculateHoursPerEmployee,
} from '@/services/laborCalculations';
import { restaurantDayBounds } from '../../supabase/functions/_shared/restaurantDate';
import type {
  LaborEmployee,
  LaborTimePunch,
} from '../../supabase/functions/_shared/labor/types';

/**
 * Each work period goes on the restaurant-local day of its clock-in
 * (America/Chicago here), not the UTC day. The two engine entry points must
 * agree for each case.
 */
const CHI = 'America/Chicago';

function hourly(id: string, rateCents = 1000): LaborEmployee {
  return {
    id,
    restaurant_id: 'rest-1',
    name: id,
    position: 'Server',
    status: 'active',
    is_active: true,
    compensation_type: 'hourly',
    hourly_rate: rateCents,
  };
}

function punch(employeeId: string, type: LaborTimePunch['punch_type'], time: string): LaborTimePunch {
  return {
    id: `${employeeId}-${type}-${time}`,
    restaurant_id: 'rest-1',
    employee_id: employeeId,
    punch_type: type,
    punch_time: time,
  } as LaborTimePunch;
}

/** Day tokens (local midnight) for calculateActualLaborCost. */
function dayToken(ymd: string, endOfDay = false): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return endOfDay ? new Date(y, m - 1, d, 23, 59, 59, 999) : new Date(y, m - 1, d);
}

/** Hours per local day from both entry points. */
function hoursByDay(
  employees: LaborEmployee[],
  punches: LaborTimePunch[],
  startYmd: string,
  endYmd: string,
) {
  const { dailyCosts } = calculateActualLaborCost(
    employees, punches, dayToken(startYmd), dayToken(endYmd, true), CHI,
  );
  const daily = Object.fromEntries(dailyCosts.map((d) => [d.date, d]));

  const bounds = restaurantDayBounds(startYmd, endYmd, CHI);
  const summaries = calculateHoursPerEmployee(employees, punches, bounds.start, bounds.end, CHI);
  const perEmployee = Object.fromEntries(summaries.map((s) => [s.employee_id, s]));
  return { daily, perEmployee };
}

describe('labor hours go on the restaurant day of the clock-in', () => {
  it('puts a 5:59pm CST clock-in and a 6:01pm CST clock-in on the same local day', () => {
    // 17:59 CST = 23:59Z (same UTC day). 18:01 CST = 00:01Z the next UTC day.
    const punches = [
      punch('early', 'clock_in', '2026-11-25T23:59:00Z'),
      punch('early', 'clock_out', '2026-11-26T01:59:00Z'),
      punch('late', 'clock_in', '2026-11-26T00:01:00Z'),
      punch('late', 'clock_out', '2026-11-26T02:01:00Z'),
    ];
    const { daily, perEmployee } = hoursByDay(
      [hourly('early'), hourly('late')], punches, '2026-11-25', '2026-11-26',
    );

    expect(daily['2026-11-25'].hours_worked).toBeCloseTo(4, 6);
    expect(daily['2026-11-26'].hours_worked).toBe(0);
    expect(perEmployee.early.hours_per_day).toEqual({ '2026-11-25': 2 });
    expect(perEmployee.late.hours_per_day).toEqual({ '2026-11-25': 2 });
  });

  it('keeps an 11-25 evening shift (20:10-23:10 CST) on 11-25, so 11-26 is 0 h and $0', () => {
    const punches = [
      punch('emp', 'clock_in', '2026-11-26T02:10:00Z'),
      punch('emp', 'clock_out', '2026-11-26T05:10:00Z'),
    ];
    const { daily, perEmployee } = hoursByDay([hourly('emp')], punches, '2026-11-25', '2026-11-26');

    expect(daily['2026-11-25'].hours_worked).toBeCloseTo(3, 6);
    expect(daily['2026-11-25'].hourly_cost).toBeCloseTo(30, 6);
    expect(daily['2026-11-26'].hours_worked).toBe(0);
    expect(daily['2026-11-26'].total_cost).toBe(0);
    expect(perEmployee.emp.hours_per_day).toEqual({ '2026-11-25': 3 });
  });

  it('keeps a close past midnight on the clock-in day', () => {
    // 18:00 CST 11-25 to 01:00 CST 11-26.
    const punches = [
      punch('emp', 'clock_in', '2026-11-26T00:00:00Z'),
      punch('emp', 'clock_out', '2026-11-26T07:00:00Z'),
    ];
    const { daily, perEmployee } = hoursByDay([hourly('emp')], punches, '2026-11-25', '2026-11-26');

    expect(daily['2026-11-25'].hours_worked).toBeCloseTo(7, 6);
    expect(daily['2026-11-26'].hours_worked).toBe(0);
    expect(perEmployee.emp.hours_per_day).toEqual({ '2026-11-25': 7 });
  });

  it('keeps the segment after a break that crosses midnight on the shift day', () => {
    // 16:00 CST in, break 23:30-00:15, out 01:00 CST: 7.5 h + 0.75 h.
    const punches = [
      punch('emp', 'clock_in', '2026-11-25T22:00:00Z'),
      punch('emp', 'break_start', '2026-11-26T05:30:00Z'),
      punch('emp', 'break_end', '2026-11-26T06:15:00Z'),
      punch('emp', 'clock_out', '2026-11-26T07:00:00Z'),
    ];
    const { daily, perEmployee } = hoursByDay([hourly('emp')], punches, '2026-11-25', '2026-11-26');

    expect(daily['2026-11-25'].hours_worked).toBeCloseTo(8.25, 6);
    expect(daily['2026-11-26'].hours_worked).toBe(0);
    expect(perEmployee.emp.hours_per_day['2026-11-25']).toBeCloseTo(8.25, 6);
    expect(perEmployee.emp.hours_per_day['2026-11-26']).toBeUndefined();
  });

  it('costs the hours after a midnight break when the period before the break has no time', () => {
    // In at 23:59 CST and a break at the same instant: the zero-length period
    // touches only 11-25. The 00:10-01:10 segment touches only 11-26, but its
    // hour goes on the shift day, 11-25.
    const punches = [
      punch('emp', 'clock_in', '2026-11-26T05:59:00Z'),
      punch('emp', 'break_start', '2026-11-26T05:59:00Z'),
      punch('emp', 'break_end', '2026-11-26T06:10:00Z'),
      punch('emp', 'clock_out', '2026-11-26T07:10:00Z'),
    ];
    const { daily, perEmployee } = hoursByDay([hourly('emp')], punches, '2026-11-25', '2026-11-26');

    expect(perEmployee.emp.hours_per_day['2026-11-25']).toBeCloseTo(1, 6);
    expect(daily['2026-11-25'].hours_worked).toBeCloseTo(1, 6);
    expect(daily['2026-11-25'].hourly_cost).toBeCloseTo(10, 6);
    expect(daily['2026-11-26'].hourly_cost).toBe(0);
  });

  it('counts the real hours across the spring-forward night (2026-03-08)', () => {
    // 22:00 CST 03-07 (04:00Z) to 06:00 CDT 03-08 (11:00Z): 7 h, not 8.
    // 17:00 CDT 03-08 (22:00Z) to 23:00 CDT (04:00Z 03-09): 6 h on 03-08.
    const punches = [
      punch('emp', 'clock_in', '2026-03-08T04:00:00Z'),
      punch('emp', 'clock_out', '2026-03-08T11:00:00Z'),
      punch('emp', 'clock_in', '2026-03-08T22:00:00Z'),
      punch('emp', 'clock_out', '2026-03-09T04:00:00Z'),
    ];
    const { daily, perEmployee } = hoursByDay([hourly('emp')], punches, '2026-03-07', '2026-03-08');

    expect(daily['2026-03-07'].hours_worked).toBeCloseTo(7, 6);
    expect(daily['2026-03-08'].hours_worked).toBeCloseTo(6, 6);
    expect(perEmployee.emp.total_hours).toBeCloseTo(13, 6);
  });

  it('counts the real hours across the fall-back night (2026-11-01)', () => {
    // 22:00 CDT 10-31 (03:00Z 11-01) to 06:00 CST 11-01 (12:00Z): 9 h, not 8.
    // 18:01 CST 11-01 = 00:01Z 11-02: still 11-01.
    const punches = [
      punch('emp', 'clock_in', '2026-11-01T03:00:00Z'),
      punch('emp', 'clock_out', '2026-11-01T12:00:00Z'),
      punch('emp', 'clock_in', '2026-11-02T00:01:00Z'),
      punch('emp', 'clock_out', '2026-11-02T02:01:00Z'),
    ];
    const { daily, perEmployee } = hoursByDay([hourly('emp')], punches, '2026-10-31', '2026-11-02');

    expect(daily['2026-10-31'].hours_worked).toBeCloseTo(9, 6);
    expect(daily['2026-11-01'].hours_worked).toBeCloseTo(2, 6);
    expect(daily['2026-11-02'].hours_worked).toBe(0);
    expect(perEmployee.emp.hours_per_day).toEqual({ '2026-10-31': 9, '2026-11-01': 2 });
  });
});

describe('Hourly worker at a Central-time restaurant (regression punches)', () => {
  // The punch times copy a real regression case (America/Chicago). The old UTC
  // engine moved the 20:00-23:00 shift on 12-02 to 12-03.
  const worker = hourly('worker');
  const punches = [
    punch('worker', 'clock_in', '2026-12-02T16:21:25.657Z'),
    punch('worker', 'clock_out', '2026-12-02T23:00:00.000Z'),
    punch('worker', 'clock_in', '2026-12-03T02:00:00.000Z'),
    punch('worker', 'clock_out', '2026-12-03T05:00:00.000Z'),
    punch('worker', 'clock_in', '2026-12-03T17:00:00.000Z'),
    punch('worker', 'clock_out', '2026-12-04T04:37:00.000Z'),
  ];

  it('puts 9.65 h on 12-02 and 11.62 h on 12-03', () => {
    const { daily, perEmployee } = hoursByDay([worker], punches, '2026-12-02', '2026-12-03');

    // 6 h 38 m 34 s + 3 h = 9.643 h (9.65 h when each shift rounds to the minute).
    expect(daily['2026-12-02'].hours_worked).toBeCloseTo(9.65, 1);
    expect(Math.abs(daily['2026-12-02'].hours_worked - 9.65)).toBeLessThan(0.01);
    expect(daily['2026-12-03'].hours_worked).toBeCloseTo(11.62, 2);
    expect(perEmployee.worker.hours_per_day['2026-12-02']).toBeCloseTo(daily['2026-12-02'].hours_worked, 6);
    expect(perEmployee.worker.hours_per_day['2026-12-03']).toBeCloseTo(11.62, 2);
  });
});
