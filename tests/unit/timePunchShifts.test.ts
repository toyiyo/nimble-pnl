import { describe, it, expect } from 'vitest';
import { buildTimePunchShifts } from '../../supabase/functions/_shared/timePunchShifts';
import { restaurantDayBounds } from '../../supabase/functions/_shared/restaurantDate';
import type { LaborEmployee as Employee, LaborTimePunch as TimePunch } from '../../supabase/functions/_shared/labor/types';

const TZ = 'America/Chicago';

function hourlyEmployee(overrides: Partial<Employee> = {}): Employee {
  return {
    id: 'e1',
    name: 'Ana',
    restaurant_id: 'r1',
    status: 'active',
    position: 'Server',
    compensation_type: 'hourly',
    hourly_rate: 1500, // cents
    ...overrides,
  };
}

function punch(id: string, employee_id: string, punch_time: string, punch_type: TimePunch['punch_type']): TimePunch {
  return { id, employee_id, restaurant_id: 'r1', punch_time, punch_type };
}

describe('buildTimePunchShifts', () => {
  it('gives one row with the restaurant day and hours for a Friday-night clock-in', () => {
    const employees = [hourlyEmployee()];
    const punches = [
      punch('p1', 'e1', '2026-09-26T02:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-09-26T08:00:00Z', 'clock_out'),
    ];
    const bounds = restaurantDayBounds('2026-09-24', '2026-09-27', TZ);

    const shifts = buildTimePunchShifts(employees, punches, bounds, TZ, 0);

    expect(shifts).toHaveLength(1);
    expect(shifts[0].date).toBe('2026-09-25');
    expect(shifts[0].hours).toBe(6);
  });

  it('drops a clock-in before bounds.start', () => {
    const employees = [hourlyEmployee()];
    const punches = [
      punch('p1', 'e1', '2026-09-20T02:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-09-20T08:00:00Z', 'clock_out'),
    ];
    const bounds = restaurantDayBounds('2026-09-24', '2026-09-27', TZ);

    const shifts = buildTimePunchShifts(employees, punches, bounds, TZ, 0);

    expect(shifts).toHaveLength(0);
  });

  it('drops a clock-in after bounds.end', () => {
    const employees = [hourlyEmployee()];
    const punches = [
      punch('p1', 'e1', '2026-10-01T02:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-10-01T08:00:00Z', 'clock_out'),
    ];
    const bounds = restaurantDayBounds('2026-09-24', '2026-09-27', TZ);

    const shifts = buildTimePunchShifts(employees, punches, bounds, TZ, 0);

    expect(shifts).toHaveLength(0);
  });

  it('keeps an overnight shift that ends after bounds.end', () => {
    const employees = [hourlyEmployee()];
    const bounds = restaurantDayBounds('2026-09-24', '2026-09-26', TZ);
    // Clock-in is inside bounds; clock-out lands after bounds.end.
    const punches = [
      punch('p1', 'e1', '2026-09-27T02:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-09-27T09:00:00Z', 'clock_out'),
    ];

    const shifts = buildTimePunchShifts(employees, punches, bounds, TZ, 0);

    expect(shifts).toHaveLength(1);
    expect(shifts[0].hours).toBe(7);
  });

  it('drops a period whose hours are below minHours, and drops a break period', () => {
    const employees = [hourlyEmployee()];
    const bounds = restaurantDayBounds('2026-09-24', '2026-09-27', TZ);
    const punches = [
      // Short clock-in/out: 0.5h, below minHours of 1.
      punch('p1', 'e1', '2026-09-26T02:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-09-26T02:30:00Z', 'clock_out'),
      // A break_start/break_end pair on a separate clock-in.
      punch('p3', 'e1', '2026-09-26T04:00:00Z', 'clock_in'),
      punch('p4', 'e1', '2026-09-26T04:15:00Z', 'break_start'),
      punch('p5', 'e1', '2026-09-26T04:30:00Z', 'break_end'),
      punch('p6', 'e1', '2026-09-26T04:31:00Z', 'clock_out'),
    ];

    const shifts = buildTimePunchShifts(employees, punches, bounds, TZ, 1);

    expect(shifts).toHaveLength(0);
  });

  it('gives cost_cents = hourly_rate x hours from the snapshot of the restaurant day, using the rate in effect that day', () => {
    const employees = [
      hourlyEmployee({
        hourly_rate: 2000, // current rate
        compensation_history: [
          {
            effective_date: '2026-09-26',
            compensation_type: 'hourly',
            amount_cents: 2000,
          },
          {
            effective_date: '2026-09-01',
            compensation_type: 'hourly',
            amount_cents: 1500, // rate before the 09-26 raise
          },
        ],
      }),
    ];
    const bounds = restaurantDayBounds('2026-09-24', '2026-09-27', TZ);
    // Friday-night shift lands on the restaurant day 2026-09-25 (before the
    // 2026-09-26 pay change), so it must use the old $15.00/hr rate.
    const punches = [
      punch('p1', 'e1', '2026-09-26T02:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-09-26T08:00:00Z', 'clock_out'),
    ];

    const shifts = buildTimePunchShifts(employees, punches, bounds, TZ, 0);

    expect(shifts).toHaveLength(1);
    expect(shifts[0].date).toBe('2026-09-25');
    expect(shifts[0].cost_cents).toBe(9000); // 6h x $15.00/hr = $90.00, in cents
  });

  it('gives cost_cents = round(hourly_rate x hours) without a divide-then-multiply rounding error', () => {
    // At $10.01/hr for 3.5h, rate*hours ($35.035, in cents: 3504.5) rounds
    // to 3504. The old (rate/100)*hours*100 path lost this half-cent step
    // to floating-point error and gave 3503 instead.
    const employees = [hourlyEmployee({ hourly_rate: 1001 })];
    const punches = [
      punch('p1', 'e1', '2026-09-26T02:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-09-26T05:30:00Z', 'clock_out'),
    ];
    const bounds = restaurantDayBounds('2026-09-24', '2026-09-27', TZ);

    const shifts = buildTimePunchShifts(employees, punches, bounds, TZ, 0);

    expect(shifts).toHaveLength(1);
    expect(shifts[0].hours).toBe(3.5);
    expect(shifts[0].cost_cents).toBe(3504);
  });

  it('gives cost_cents = null for a salary or contractor employee', () => {
    const employees = [
      hourlyEmployee({
        id: 'e2',
        compensation_type: 'salary',
        salary_amount: 500000,
        pay_period_type: 'bi-weekly',
      }),
      hourlyEmployee({
        id: 'e3',
        compensation_type: 'contractor',
        contractor_payment_amount: 100000,
        contractor_payment_interval: 'weekly',
      }),
    ];
    const bounds = restaurantDayBounds('2026-09-24', '2026-09-27', TZ);
    const punches = [
      punch('p1', 'e2', '2026-09-26T02:00:00Z', 'clock_in'),
      punch('p2', 'e2', '2026-09-26T08:00:00Z', 'clock_out'),
      punch('p3', 'e3', '2026-09-26T02:00:00Z', 'clock_in'),
      punch('p4', 'e3', '2026-09-26T08:00:00Z', 'clock_out'),
    ];

    const shifts = buildTimePunchShifts(employees, punches, bounds, TZ, 0);

    expect(shifts).toHaveLength(2);
    for (const shift of shifts) {
      expect(shift.cost_cents).toBeNull();
    }
  });

  it('gives fields matching the current Shift type in executeGetTimePunches', () => {
    const employees = [hourlyEmployee()];
    const bounds = restaurantDayBounds('2026-09-24', '2026-09-27', TZ);
    const punches = [
      punch('p1', 'e1', '2026-09-26T02:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-09-26T08:00:00Z', 'clock_out'),
    ];

    const shifts = buildTimePunchShifts(employees, punches, bounds, TZ, 0);

    expect(shifts).toHaveLength(1);
    expect(shifts[0]).toEqual({
      employee_id: 'e1',
      employee_name: 'Ana',
      position: 'Server',
      compensation_type: 'hourly',
      start_time: '2026-09-26T02:00:00.000Z',
      end_time: '2026-09-26T08:00:00.000Z',
      start_time_local: '2026-09-25T21:00:00-05:00',
      end_time_local: '2026-09-26T03:00:00-05:00',
      tz: 'America/Chicago',
      hours: 6,
      cost_cents: 9000,
      date: '2026-09-25',
      clock_in_punch_id: 'p1',
      clock_out_punch_id: 'p2',
    });
  });
});

describe('buildTimePunchShifts local time', () => {
  it('adds the local times and the tz to each row', () => {
    const punches = [
      punch('p1', 'e1', '2026-12-05T23:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-12-06T05:00:00Z', 'clock_out'),
    ];
    const bounds = restaurantDayBounds('2026-12-05', '2026-12-05', TZ);
    const [row] = buildTimePunchShifts([hourlyEmployee()], punches, bounds, TZ, 0);
    expect(row).toMatchObject({
      start_time: '2026-12-05T23:00:00.000Z',
      start_time_local: '2026-12-05T17:00:00-06:00',
      end_time_local: '2026-12-05T23:00:00-06:00',
      tz: TZ,
    });
  });
});

describe('buildTimePunchShifts punch ids next to a break', () => {
  it('gives the break punch ids to the work periods on each side of a break', () => {
    const punches = [
      punch('in', 'e1', '2026-12-05T15:00:00Z', 'clock_in'),
      punch('bs', 'e1', '2026-12-05T18:00:00Z', 'break_start'),
      punch('be', 'e1', '2026-12-05T18:30:00Z', 'break_end'),
      punch('out', 'e1', '2026-12-05T23:00:00Z', 'clock_out'),
    ];
    const bounds = restaurantDayBounds('2026-12-05', '2026-12-05', TZ);
    const rows = buildTimePunchShifts([hourlyEmployee()], punches, bounds, TZ, 0);
    expect(rows.map((r) => [r.clock_in_punch_id, r.clock_out_punch_id])).toEqual([
      ['in', 'bs'],
      ['be', 'out'],
    ]);
  });

  it('gives the break_end id to the work after a break when clock_in, break_start and break_end share an instant', () => {
    const punches = [
      punch('in', 'e1', '2026-12-05T15:00:00Z', 'clock_in'),
      punch('bs', 'e1', '2026-12-05T15:00:00Z', 'break_start'),
      punch('be', 'e1', '2026-12-05T15:00:00Z', 'break_end'),
      punch('out', 'e1', '2026-12-05T16:00:00Z', 'clock_out'),
    ];
    const bounds = restaurantDayBounds('2026-12-05', '2026-12-05', TZ);
    const rows = buildTimePunchShifts([hourlyEmployee()], punches, bounds, TZ, 0);
    const hour = rows.find((r) => r.hours === 1)!;
    expect([hour.clock_in_punch_id, hour.clock_out_punch_id]).toEqual(['be', 'out']);
  });

  it('gives the clock_out id to the work before a clock_out at the instant of a later break_start', () => {
    const punches = [
      punch('in', 'e1', '2026-12-05T15:00:00Z', 'clock_in'),
      punch('out', 'e1', '2026-12-05T16:00:00Z', 'clock_out'),
      punch('in2', 'e1', '2026-12-05T16:00:00Z', 'clock_in'),
      punch('bs', 'e1', '2026-12-05T16:00:00Z', 'break_start'),
    ];
    const bounds = restaurantDayBounds('2026-12-05', '2026-12-05', TZ);
    const rows = buildTimePunchShifts([hourlyEmployee()], punches, bounds, TZ, 0);
    const hour = rows.find((r) => r.hours === 1)!;
    expect([hour.clock_in_punch_id, hour.clock_out_punch_id]).toEqual(['in', 'out']);
  });

  it('gives the clock_out id to the work before a clock_in, break_start and break_end at the same instant', () => {
    // The parser makes a zero-length break at 16:00. The first work period
    // still ends at the clock_out punch, not at the break_start punch.
    const punches = [
      punch('in', 'e1', '2026-12-05T15:00:00Z', 'clock_in'),
      punch('out', 'e1', '2026-12-05T16:00:00Z', 'clock_out'),
      punch('in2', 'e1', '2026-12-05T16:00:00Z', 'clock_in'),
      punch('bs', 'e1', '2026-12-05T16:00:00Z', 'break_start'),
      punch('be', 'e1', '2026-12-05T16:00:00Z', 'break_end'),
      punch('out2', 'e1', '2026-12-05T17:00:00Z', 'clock_out'),
    ];
    const bounds = restaurantDayBounds('2026-12-05', '2026-12-05', TZ);
    const rows = buildTimePunchShifts([hourlyEmployee()], punches, bounds, TZ, 0);
    expect(rows.map((r) => [r.clock_in_punch_id, r.clock_out_punch_id])).toEqual([
      ['in', 'out'],
      ['be', 'out2'],
    ]);
  });

  it('gives the break_start id to the work before an ongoing break (no break_end yet)', () => {
    const punches = [
      punch('in', 'e1', '2026-12-05T16:00:00Z', 'clock_in'),
      punch('bs', 'e1', '2026-12-05T18:00:00Z', 'break_start'),
    ];
    const bounds = restaurantDayBounds('2026-12-05', '2026-12-05', TZ);
    const rows = buildTimePunchShifts([hourlyEmployee()], punches, bounds, TZ, 0);
    const work = rows.find((r) => r.hours === 2)!;
    expect([work.clock_in_punch_id, work.clock_out_punch_id]).toEqual(['in', 'bs']);
  });

  it('keeps the ids of each employee apart when two employees punch at the same instant', () => {
    const punches = [
      punch('a-in', 'e1', '2026-12-05T15:00:00Z', 'clock_in'),
      punch('b-in', 'e2', '2026-12-05T15:00:00Z', 'clock_in'),
      punch('a-out', 'e1', '2026-12-05T20:00:00Z', 'clock_out'),
      punch('b-out', 'e2', '2026-12-05T20:00:00Z', 'clock_out'),
    ];
    const bounds = restaurantDayBounds('2026-12-05', '2026-12-05', TZ);
    const employees = [hourlyEmployee(), hourlyEmployee({ id: 'e2', name: 'Ben' })];
    const rows = buildTimePunchShifts(employees, punches, bounds, TZ, 0);
    expect(rows.map((r) => [r.employee_id, r.clock_in_punch_id, r.clock_out_punch_id])).toEqual([
      ['e1', 'a-in', 'a-out'],
      ['e2', 'b-in', 'b-out'],
    ]);
  });
});
