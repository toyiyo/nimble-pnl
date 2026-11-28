import { describe, it, expect } from 'vitest';
import { paidShiftHours } from '../../supabase/functions/_shared/schedulingContext';
import {
  consecutiveDays,
  slotWarnings,
  weekDays,
  weekHours,
  type CoverageShift,
  type Slot,
} from '../../supabase/functions/_shared/findCoverage';

const TZ = 'UTC';

let seq = 0;
function shift(employee_id: string, start: string, end: string, extra: Partial<CoverageShift> = {}): CoverageShift {
  seq += 1;
  return { id: `s${seq}`, employee_id, start_time: start, end_time: end, status: 'scheduled', ...extra };
}

function slot(start: string, end: string, date = start.slice(0, 10)): Slot {
  return { date, startIso: start, endIso: end };
}

describe('paidShiftHours', () => {
  it('subtracts the break in minutes', () => {
    expect(paidShiftHours({ start_time: '2026-12-01T09:00:00Z', end_time: '2026-12-01T17:00:00Z', break_duration: 30 })).toBe(7.5);
  });

  it('treats a missing break as zero', () => {
    expect(paidShiftHours({ start_time: '2026-12-01T09:00:00Z', end_time: '2026-12-01T13:00:00Z' })).toBe(4);
  });

  it('never returns a negative value', () => {
    expect(paidShiftHours({ start_time: '2026-12-01T09:00:00Z', end_time: '2026-12-01T09:30:00Z', break_duration: 60 })).toBe(0);
  });
});

describe('slotWarnings', () => {
  const s = slot('2026-12-01T16:00:00Z', '2026-12-01T22:00:00Z');

  it('returns one overlap for an overlapping shift, not two', () => {
    const other = shift('e1', '2026-12-01T15:00:00Z', '2026-12-01T19:00:00Z');
    const w = slotWarnings('e1', s, [other]);
    expect(w).toEqual([{ type: 'overlap', other: other }]);
  });

  it('flags short rest after an earlier shift', () => {
    const other = shift('e1', '2026-12-01T03:00:00Z', '2026-12-01T09:30:00Z');
    const w = slotWarnings('e1', s, [other]);
    expect(w).toEqual([{ type: 'short_rest', other, rest_hours: 6.5 }]);
  });

  it('flags short rest before a later shift', () => {
    const other = shift('e1', '2026-12-02T04:00:00Z', '2026-12-02T10:00:00Z');
    const w = slotWarnings('e1', s, [other]);
    expect(w).toEqual([{ type: 'short_rest', other, rest_hours: 6 }]);
  });

  it('ignores shifts of other employees and cancelled shifts', () => {
    const w = slotWarnings('e1', s, [
      shift('e2', '2026-12-01T15:00:00Z', '2026-12-01T19:00:00Z'),
      shift('e1', '2026-12-01T15:00:00Z', '2026-12-01T19:00:00Z', { status: 'cancelled' }),
    ]);
    expect(w).toEqual([]);
  });

  it('gives no flag for a rest of 8 hours or more', () => {
    const w = slotWarnings('e1', s, [shift('e1', '2026-12-01T00:00:00Z', '2026-12-01T08:00:00Z')]);
    expect(w).toEqual([]);
  });

  it('finds an overlap between an overnight slot and a next-day morning shift', () => {
    const night = slot('2026-12-01T22:00:00Z', '2026-12-02T06:00:00Z', '2026-12-01');
    const morning = shift('e1', '2026-12-02T05:00:00Z', '2026-12-02T11:00:00Z');
    expect(slotWarnings('e1', night, [morning])).toEqual([{ type: 'overlap', other: morning }]);
  });
});

describe('weekHours', () => {
  it('sums paid hours of live shifts that start in the week', () => {
    const shifts = [
      shift('e1', '2026-11-30T09:00:00Z', '2026-11-30T17:00:00Z', { break_duration: 30 }),
      shift('e1', '2026-12-06T09:00:00Z', '2026-12-06T13:00:00Z', { status: 'completed' }),
      shift('e1', '2026-12-02T09:00:00Z', '2026-12-02T17:00:00Z', { status: 'cancelled' }),
      shift('e1', '2026-12-07T09:00:00Z', '2026-12-07T17:00:00Z'),
      shift('e1', '2026-11-29T09:00:00Z', '2026-11-29T17:00:00Z'),
      shift('e2', '2026-12-01T09:00:00Z', '2026-12-01T17:00:00Z'),
    ];
    expect(weekHours('e1', shifts, '2026-11-30', '2026-12-06', TZ)).toBe(11.5);
  });

  it('uses the restaurant-local start day', () => {
    // 2026-11-30T03:00Z is 2026-11-29 21:00 in Chicago, the week before.
    const shifts = [shift('e1', '2026-11-30T03:00:00Z', '2026-11-30T07:00:00Z')];
    expect(weekHours('e1', shifts, '2026-11-30', '2026-12-06', 'America/Chicago')).toBe(0);
  });
});

describe('weekDays', () => {
  it('returns the local days of live shifts in the week', () => {
    const shifts = [
      shift('e1', '2026-11-30T09:00:00Z', '2026-11-30T17:00:00Z'),
      shift('e1', '2026-11-30T18:00:00Z', '2026-11-30T20:00:00Z'),
      shift('e1', '2026-12-02T09:00:00Z', '2026-12-02T17:00:00Z', { status: 'cancelled' }),
      shift('e1', '2026-12-08T09:00:00Z', '2026-12-08T17:00:00Z'),
    ];
    expect([...weekDays('e1', shifts, '2026-11-30', '2026-12-06', TZ)].sort()).toEqual(['2026-11-30']);
  });
});

describe('consecutiveDays', () => {
  const day = (d: string) => shift('e1', `${d}T09:00:00Z`, `${d}T17:00:00Z`);

  it('counts the slot day alone as 1', () => {
    expect(consecutiveDays('e1', [], '2026-12-02', TZ)).toBe(1);
  });

  it('joins days before and after the slot', () => {
    const shifts = [day('2026-11-30'), day('2026-12-01'), day('2026-12-03')];
    expect(consecutiveDays('e1', shifts, '2026-12-02', TZ)).toBe(4);
  });

  it('stops at a gap', () => {
    const shifts = [day('2026-11-29'), day('2026-12-01')];
    expect(consecutiveDays('e1', shifts, '2026-12-02', TZ)).toBe(2);
  });

  it('crosses the week edge', () => {
    const shifts = [day('2026-11-28'), day('2026-11-29'), day('2026-11-30')];
    expect(consecutiveDays('e1', shifts, '2026-12-01', TZ)).toBe(4);
  });

  it('stops at 6 days on each side', () => {
    const shifts = Array.from({ length: 10 }, (_, i) => day(`2026-11-${String(20 + i).padStart(2, '0')}`));
    expect(consecutiveDays('e1', shifts, '2026-11-30', TZ)).toBe(7);
  });

  it('skips cancelled shifts and other employees', () => {
    const shifts = [
      shift('e1', '2026-12-01T09:00:00Z', '2026-12-01T17:00:00Z', { status: 'cancelled' }),
      shift('e2', '2026-12-01T09:00:00Z', '2026-12-01T17:00:00Z'),
    ];
    expect(consecutiveDays('e1', shifts, '2026-12-02', TZ)).toBe(1);
  });
});
