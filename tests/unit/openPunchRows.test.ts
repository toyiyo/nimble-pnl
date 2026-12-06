import { describe, it, expect } from 'vitest';
import { buildTimePunchShifts, openPunchRows } from '../../supabase/functions/_shared/timePunchShifts';
import { restaurantDayBounds } from '../../supabase/functions/_shared/restaurantDate';
import type { LaborEmployee as Employee, LaborTimePunch as TimePunch } from '../../supabase/functions/_shared/labor/types';

const TZ = 'America/Chicago';
const NOW = new Date('2026-12-06T04:00:00Z'); // Sat Dec 5, 10:00 PM in Chicago.
const BOUNDS = restaurantDayBounds('2026-12-05', '2026-12-05', TZ);

const employees: Employee[] = [
  { id: 'e1', name: 'Ana', restaurant_id: 'r1', status: 'active', is_active: true, position: 'Server', compensation_type: 'hourly', hourly_rate: 1500 },
  { id: 'e2', name: 'Bo', restaurant_id: 'r1', status: 'active', is_active: true, position: 'Cook', compensation_type: 'hourly', hourly_rate: 1600 },
  { id: 'e3', name: 'Cy', restaurant_id: 'r1', status: 'active', is_active: true, position: 'Host', compensation_type: 'hourly', hourly_rate: 1400 },
];

function punch(id: string, employee_id: string, punch_time: string, punch_type: TimePunch['punch_type']): TimePunch {
  return { id, employee_id, restaurant_id: 'r1', punch_time, punch_type };
}

describe('openPunchRows', () => {
  it('gives one open row for a clocked-in employee, with the hours so far less the closed break', () => {
    const punches = [
      punch('p1', 'e1', '2026-12-05T22:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-12-06T00:00:00Z', 'break_start'),
      punch('p3', 'e1', '2026-12-06T00:30:00Z', 'break_end'),
    ];
    const rows = openPunchRows(employees, punches, BOUNDS, TZ, NOW);
    expect(rows).toEqual([
      {
        open: true,
        employee_id: 'e1',
        employee_name: 'Ana',
        position: 'Server',
        start_time: '2026-12-05T22:00:00.000Z',
        start_time_local: expect.stringMatching(/^2026-12-05T16:00:00/),
        tz: TZ,
        date: '2026-12-05',
        hours_so_far: 5.5,
        on_break: false,
        clock_in_punch_id: 'p1',
      },
    ]);
  });

  it('marks an employee on break and stops the hours at the break start', () => {
    const punches = [
      punch('p1', 'e2', '2026-12-06T01:00:00Z', 'clock_in'),
      punch('p2', 'e2', '2026-12-06T03:00:00Z', 'break_start'),
    ];
    const [row] = openPunchRows(employees, punches, BOUNDS, TZ, NOW);
    expect(row).toMatchObject({ on_break: true, hours_so_far: 2 });
  });

  it('skips a closed shift and a clock-in older than 16 h', () => {
    const punches = [
      punch('p1', 'e1', '2026-12-05T14:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-12-05T20:00:00Z', 'clock_out'),
      punch('p3', 'e3', '2026-12-05T06:30:00Z', 'clock_in'),
    ];
    expect(openPunchRows(employees, punches, BOUNDS, TZ, NOW)).toEqual([]);
  });

  it('does not overlap the closed rows of buildTimePunchShifts', () => {
    const punches = [
      punch('p1', 'e1', '2026-12-05T14:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-12-05T20:00:00Z', 'clock_out'),
      punch('p3', 'e1', '2026-12-05T23:00:00Z', 'clock_in'),
    ];
    const closed = buildTimePunchShifts(employees, punches, BOUNDS, TZ, 0);
    const open = openPunchRows(employees, punches, BOUNDS, TZ, NOW);
    expect(closed.map((s) => s.clock_in_punch_id)).toEqual(['p1']);
    expect(open.map((s) => s.clock_in_punch_id)).toEqual(['p3']);
  });
});

describe('buildTimePunchShifts punch ids', () => {
  it('gives the clock-in and clock-out punch ids of each period', () => {
    const punches = [
      punch('p1', 'e1', '2026-12-05T14:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-12-05T20:00:00Z', 'clock_out'),
    ];
    const [row] = buildTimePunchShifts(employees, punches, BOUNDS, TZ, 0);
    expect(row).toMatchObject({ clock_in_punch_id: 'p1', clock_out_punch_id: 'p2' });
  });
});
