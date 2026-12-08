import { describe, it, expect } from 'vitest';
import { buildTimePunchShifts, openPunchRows, punchesUpTo, rawPunchRows, withoutOpenShiftSegments } from '../../supabase/functions/_shared/timePunchShifts';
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
  return { id, employee_id, restaurant_id: 'r1', punch_time, punch_type, created_at: punch_time, updated_at: punch_time };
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

  it('ignores a punch after now: a clock-out saved ahead of time does not close the shift', () => {
    const punches = [
      punch('p1', 'e1', '2026-12-05T22:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-12-06T05:00:00Z', 'clock_out'),
    ];
    const rows = openPunchRows(employees, punches, BOUNDS, TZ, NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ employee_id: 'e1', hours_so_far: 6, on_break: false });
  });

  it('gives no rows, and no raw rows, for a restaurant with no punches', () => {
    expect(openPunchRows(employees, [], BOUNDS, TZ, NOW)).toEqual([]);
    expect(rawPunchRows(employees, [], BOUNDS, TZ, 10)).toEqual({ rows: [], has_more: false });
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

  it('gives no open row when a clock-out follows the last clock-in, also with a later orphan break start', () => {
    // 8:00 AM to 4:00 PM in Chicago, then a stray break start at 8:00 PM.
    const punches = [
      punch('p1', 'e1', '2026-12-05T14:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-12-05T22:00:00Z', 'clock_out'),
      punch('p3', 'e1', '2026-12-06T02:00:00Z', 'break_start'),
    ];
    expect(openPunchRows(employees, punches, BOUNDS, TZ, NOW)).toEqual([]);
  });

  it('keeps an open shift whose last punch is a break start after a clock-in', () => {
    const punches = [
      punch('p1', 'e1', '2026-12-05T14:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-12-05T22:00:00Z', 'clock_out'),
      punch('p3', 'e1', '2026-12-06T00:00:00Z', 'clock_in'),
      punch('p4', 'e1', '2026-12-06T03:00:00Z', 'break_start'),
    ];
    const rows = openPunchRows(employees, punches, BOUNDS, TZ, NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ clock_in_punch_id: 'p3', hours_so_far: 3, on_break: true });
  });

  it('with the punchesUpTo cutoff, a clock-out saved ahead of time gives an open row and no closed shift', () => {
    const punches = [
      punch('p1', 'e1', '2026-12-05T22:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-12-06T05:00:00Z', 'clock_out'),
    ];
    expect(punchesUpTo(punches, NOW).map((p) => p.id)).toEqual(['p1']);
    expect(buildTimePunchShifts(employees, punchesUpTo(punches, NOW), BOUNDS, TZ, 0)).toEqual([]);
    expect(openPunchRows(employees, punches, BOUNDS, TZ, NOW)).toHaveLength(1);
    // Without the cutoff, the same shift is also a closed shift.
    expect(buildTimePunchShifts(employees, punches, BOUNDS, TZ, 0)).toHaveLength(1);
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

  it('takes the segment before a break of an open shift out of the closed rows, and keeps an earlier shift', () => {
    // Ana: a closed shift, then an open shift with a closed break. Bo: a
    // closed shift only. At 10 PM (04:00Z), the open shift has 5.5 h so far.
    const punches = [
      punch('a1', 'e1', '2026-12-05T13:00:00Z', 'clock_in'),
      punch('a2', 'e1', '2026-12-05T17:00:00Z', 'clock_out'),
      punch('a3', 'e1', '2026-12-05T22:00:00Z', 'clock_in'),
      punch('a4', 'e1', '2026-12-06T00:00:00Z', 'break_start'),
      punch('a5', 'e1', '2026-12-06T00:30:00Z', 'break_end'),
      punch('b1', 'e2', '2026-12-05T14:00:00Z', 'clock_in'),
      punch('b2', 'e2', '2026-12-05T20:00:00Z', 'clock_out'),
    ];
    const built = buildTimePunchShifts(employees, punchesUpTo(punches, NOW), BOUNDS, TZ, 0);
    // The parser gives a row for the segment a3 to a4.
    expect(built.map((s) => s.clock_in_punch_id).sort()).toEqual(['a1', 'a3', 'b1']);
    const open = openPunchRows(employees, punches, BOUNDS, TZ, NOW);
    expect(open).toEqual([expect.objectContaining({ employee_id: 'e1', hours_so_far: 5.5 })]);

    const closed = withoutOpenShiftSegments(built, open);
    expect(closed.map((s) => s.clock_in_punch_id).sort()).toEqual(['a1', 'b1']);
  });

  it('keeps each row when there is no open shift', () => {
    const rows = [{ employee_id: 'e1', start_time: '2026-12-05T22:00:00.000Z' }];
    expect(withoutOpenShiftSegments(rows, [])).toEqual(rows);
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

describe('rawPunchRows', () => {
  it('gives every punch of the period with its id, also a break punch and a double clock-in', () => {
    const punches = [
      punch('p1', 'e1', '2026-12-05T15:00:00Z', 'clock_in'),
      punch('p2', 'e1', '2026-12-05T15:02:00Z', 'clock_in'),
      punch('p3', 'e1', '2026-12-05T18:00:00Z', 'break_start'),
      punch('p4', 'e1', '2026-12-05T18:30:00Z', 'break_end'),
      punch('p5', 'e1', '2026-12-05T23:00:00Z', 'clock_out'),
      // The lookahead of the next day is not in the period.
      punch('p6', 'e2', '2026-12-06T15:00:00Z', 'clock_in'),
    ];
    const { rows, has_more } = rawPunchRows(employees, punches, BOUNDS, TZ, 50);
    expect(rows.map((r) => [r.punch_id, r.punch_type])).toEqual([
      ['p5', 'clock_out'], ['p4', 'break_end'], ['p3', 'break_start'], ['p2', 'clock_in'], ['p1', 'clock_in'],
    ]);
    expect(rows[0]).toMatchObject({ employee_id: 'e1', employee_name: 'Ana', tz: TZ, punch_time_local: '2026-12-05T17:00:00-06:00' });
    expect(has_more).toBe(false);
    expect(rawPunchRows(employees, punches, BOUNDS, TZ, 2)).toMatchObject({ has_more: true });
  });
});
