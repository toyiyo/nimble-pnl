import { describe, it, expect } from 'vitest';
import {
  consecutiveDays,
  MissingConflictRowError,
  rankCoverage,
  round2,
  slotWarnings,
  weekDays,
  weekHours,
  type CoverageEmployee,
  type CoverageShift,
  type RankInput,
  type Slot,
  type SlotConflictRow,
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

// ---------------------------------------------------------------------------
// rankCoverage: rules and rank order
// ---------------------------------------------------------------------------

// Tuesday 2026-12-01 16:00-22:00 UTC. The week is 2026-11-30 to 2026-12-06.
const SLOT: RankInput['slot'] = {
  date: '2026-12-01',
  startIso: '2026-12-01T16:00:00.000Z',
  endIso: '2026-12-01T22:00:00.000Z',
  hours: 6,
};

function emp(id: string, extra: Partial<CoverageEmployee> = {}): CoverageEmployee {
  return { id, name: id.toUpperCase(), position: 'Server', area: 'FOH', date_of_birth: null, is_minor: false, ...extra };
}

function row(employee_id: string, conflicts: SlotConflictRow['conflicts'] = [], has = true): SlotConflictRow {
  return { employee_id, has_recurring_availability: has, conflicts };
}

function input(employees: CoverageEmployee[], extra: Partial<RankInput> = {}): RankInput {
  return {
    slot: SLOT,
    tz: TZ,
    weekStart: '2026-11-30',
    weekEnd: '2026-12-06',
    employees,
    conflicts: employees.map((e) => row(e.id)),
    shifts: [],
    filters: {},
    ...extra,
  };
}

const ids = (list: { employee_id: string }[]) => list.map((r) => r.employee_id);
const codes = (list: { code: string }[]) => list.map((r) => r.code);

describe('rankCoverage exclusion reasons', () => {
  it('excludes an employee with an overlapping shift', () => {
    const other = shift('a', '2026-12-01T15:00:00Z', '2026-12-01T19:00:00Z');
    const r = rankCoverage(input([emp('a'), emp('b')], { shifts: [other] }));
    expect(ids(r.candidates)).toEqual(['b']);
    expect(r.excluded).toEqual([
      { employee_id: 'a', name: 'A', reasons: [{ code: 'overlap', message: 'Works 2026-12-01 15:00-19:00' }] },
    ]);
  });

  it('excludes an employee with approved time off', () => {
    const conflicts = [row('a', [{ type: 'time_off', source: null, status: 'approved', start_date: '2026-12-01', end_date: '2026-12-02', message: 'Time off approved (2026-12-01 to 2026-12-02)' }]), row('b')];
    const r = rankCoverage(input([emp('a'), emp('b')], { conflicts }));
    expect(ids(r.candidates)).toEqual(['b']);
    expect(r.excluded[0].reasons).toEqual([{ code: 'time_off_approved', message: 'Time off approved (2026-12-01 to 2026-12-02)' }]);
  });

  it('excludes an employee with an availability conflict', () => {
    const conflicts = [row('a', [{ type: 'availability', source: 'recurring', status: null, start_date: null, end_date: null, message: 'Shift is outside employee availability' }])];
    const r = rankCoverage(input([emp('a')], { conflicts }));
    expect(r.candidates).toEqual([]);
    expect(r.excluded[0].reasons).toEqual([{ code: 'availability', message: 'Shift is outside employee availability' }]);
  });

  it('excludes an employee who is unavailable on the day (exception)', () => {
    const conflicts = [row('a', [{ type: 'availability', source: 'exception', status: null, start_date: null, end_date: null, message: 'Employee is unavailable on 2026-12-01' }])];
    const r = rankCoverage(input([emp('a')], { conflicts }));
    expect(codes(r.excluded[0].reasons)).toEqual(['availability']);
  });

  it('lists every reason of one employee', () => {
    const other = shift('a', '2026-12-01T15:00:00Z', '2026-12-01T19:00:00Z');
    const conflicts = [row('a', [
      { type: 'time_off', source: null, status: 'approved', start_date: '2026-12-01', end_date: '2026-12-01', message: 'x' },
      { type: 'availability', source: 'recurring', status: null, start_date: null, end_date: null, message: 'y' },
    ])];
    const r = rankCoverage(input([emp('a')], { conflicts, shifts: [other] }));
    expect(codes(r.excluded[0].reasons)).toEqual(['overlap', 'time_off_approved', 'availability']);
  });

  it('throws MissingConflictRowError when an employee has no conflict row (fail closed)', () => {
    expect(() => rankCoverage(input([emp('a')], { conflicts: [] }))).toThrow(MissingConflictRowError);
    expect(() => rankCoverage(input([emp('a')], { conflicts: [] }))).toThrow('No conflict check for employee a');
  });

  it('sorts excluded rows by name, then id', () => {
    const conflicts = ['c', 'a', 'b'].map((id) => row(id, [{ type: 'availability', source: 'recurring', status: null, start_date: null, end_date: null, message: 'm' }]));
    const r = rankCoverage(input([emp('c', { name: 'Zed' }), emp('a', { name: 'Amy' }), emp('b', { name: 'Amy' })], { conflicts }));
    expect(ids(r.excluded)).toEqual(['a', 'b', 'c']);
  });
});

describe('rankCoverage soft flags', () => {
  it('flags short rest before the slot and keeps the employee', () => {
    const other = shift('a', '2026-12-01T03:00:00Z', '2026-12-01T09:30:00Z');
    const r = rankCoverage(input([emp('a')], { shifts: [other] }));
    expect(r.candidates[0].flags).toEqual([
      { code: 'short_rest', message: '6.5 h of rest between the slot and the shift 2026-12-01 03:00-09:30' },
    ]);
  });

  it('flags short rest after the slot', () => {
    const other = shift('a', '2026-12-02T04:00:00Z', '2026-12-02T10:00:00Z');
    const r = rankCoverage(input([emp('a')], { shifts: [other] }));
    expect(r.candidates[0].flags).toEqual([
      { code: 'short_rest', message: '6 h of rest between the slot and the shift 2026-12-02 04:00-10:00' },
    ]);
  });

  it('flags pending time off and shows it', () => {
    const conflicts = [row('a', [{ type: 'time_off', source: null, status: 'pending', start_date: '2026-11-30', end_date: '2026-12-02', message: 'Time off pending (2026-11-30 to 2026-12-02)' }])];
    const r = rankCoverage(input([emp('a')], { conflicts }));
    expect(r.candidates[0].flags).toEqual([{ code: 'time_off_pending', message: 'Time off pending (2026-11-30 to 2026-12-02)' }]);
    expect(r.candidates[0].time_off).toEqual({ status: 'pending', start_date: '2026-11-30', end_date: '2026-12-02' });
  });

  it('flags hours over the weekly cap', () => {
    const shifts = ['2026-11-30', '2026-12-02', '2026-12-03', '2026-12-04'].map((d) => shift('a', `${d}T08:00:00Z`, `${d}T17:00:00Z`));
    const r = rankCoverage(input([emp('a')], { shifts }));
    const c = r.candidates[0];
    expect(c.week_hours).toBe(36);
    expect(c.hours_left).toBe(4);
    expect(c.hours_left_after_slot).toBe(-2);
    expect(c.flags).toContainEqual({ code: 'over_hour_cap', message: '42 h after the slot, cap 40 h' });
  });

  it('uses the 18 h cap for an employee under 16', () => {
    const r = rankCoverage(input([emp('a', { date_of_birth: '2012-01-01', is_minor: true })]));
    expect(r.candidates[0].max_weekly_hours).toBe(18);
  });

  it('flags more than 5 days in a row in the week', () => {
    const shifts = ['2026-11-30', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'].map((d) => shift('a', `${d}T08:00:00Z`, `${d}T10:00:00Z`));
    const r = rankCoverage(input([emp('a')], { shifts }));
    expect(r.candidates[0].consecutive_days).toBe(6);
    expect(codes(r.candidates[0].flags)).toEqual(['over_consecutive_days']);
  });

  it('gives no streak flag at exactly 5 days', () => {
    const shifts = ['2026-11-30', '2026-12-02', '2026-12-03', '2026-12-04'].map((d) => shift('a', `${d}T08:00:00Z`, `${d}T10:00:00Z`));
    const r = rankCoverage(input([emp('a')], { shifts }));
    expect(r.candidates[0].flags).toEqual([]);
  });

  it('shows no_availability_set when the employee has no recurring rows', () => {
    const r = rankCoverage(input([emp('a')], { conflicts: [row('a', [], false)] }));
    expect(r.candidates[0].availability).toBe('no_availability_set');
  });
});

describe('rankCoverage review fixes', () => {
  it('rounds the rest down, so a rest below 8 h never shows as 8 h', () => {
    // Ends 7 h 58 min before the slot start.
    const other = shift('a', '2026-12-01T00:00:00Z', '2026-12-01T08:02:00Z');
    const r = rankCoverage(input([emp('a')], { shifts: [other] }));
    expect(r.candidates[0].flags[0].message).toBe('7.9 h of rest between the slot and the shift 2026-12-01 00:00-08:02');
  });

  it('gives one pending time-off flag for two pending requests', () => {
    const p = (d: string) => ({ type: 'time_off' as const, source: null, status: 'pending', start_date: d, end_date: d, message: `p ${d}` });
    const r = rankCoverage(input([emp('a')], { conflicts: [row('a', [p('2026-12-01'), p('2026-12-01')])] }));
    expect(codes(r.candidates[0].flags)).toEqual(['time_off_pending']);
  });

  it('clamps a negative break, as the labor engine does', () => {
    const s = [shift('a', '2026-11-30T08:00:00Z', '2026-11-30T16:00:00Z', { break_duration: -30 })];
    expect(rankCoverage(input([emp('a')], { shifts: s })).candidates[0].week_hours).toBe(8);
  });

  it('gives no cap flag for an exact 40 h total that float addition puts a hair above 40', () => {
    // Ten shifts of 3 h 6 min sum to 31.000000000000007 h in floating point. With a 9 h slot the paid total is 40 h.
    const days = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
    const shifts = days.flatMap((d) => [
      shift('a', `${d}T00:00:00Z`, `${d}T03:06:00Z`),
      shift('a', `${d}T12:00:00Z`, `${d}T15:06:00Z`),
    ]);
    const slot = { date: '2026-12-06', startIso: '2026-12-06T08:00:00.000Z', endIso: '2026-12-06T17:00:00.000Z', hours: 9 };
    const c = rankCoverage(input([emp('a')], { shifts, slot })).candidates[0];
    expect(c.week_hours).toBe(31);
    expect(c.hours_left_after_slot).toBe(0);
    expect(codes(c.flags)).not.toContain('over_hour_cap');
  });

  it('flags a tiny excess over the cap that rounds to zero', () => {
    // 34 h 0 min 1 s + 6 h slot is 1 s over 40 h.
    const s = [shift('a', '2026-11-30T00:00:00Z', '2026-12-01T10:00:01Z')];
    const c = rankCoverage(input([emp('a')], { shifts: s })).candidates[0];
    expect(c.hours_left_after_slot).toBe(0);
    expect(codes(c.flags)).toContain('over_hour_cap');
  });

  it('counts days across the week edge, but flags only the days in the week', () => {
    // Thu-Sun of the week before, Mon of this week, slot on Tue.
    const days = ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'];
    const s = days.map((d) => shift('a', `${d}T08:00:00Z`, `${d}T10:00:00Z`));
    const c = rankCoverage(input([emp('a')], { shifts: s })).candidates[0];
    expect(c.consecutive_days).toBe(6);
    expect(codes(c.flags)).not.toContain('over_consecutive_days');
  });
});

describe('round2', () => {
  it('gives 0 for a tiny negative value and keeps NaN', () => {
    expect(Object.is(round2(-0.001), 0)).toBe(true);
    expect(round2(Number.NaN)).toBeNaN();
    expect(round2(1.005)).toBe(1);
  });
});

describe('rankCoverage rank order', () => {
  it('1. puts both matches first, then position only, then area only, then none', () => {
    const employees = [
      emp('none', { position: 'Cook', area: 'BOH' }),
      emp('area', { position: 'Cook', area: 'FOH' }),
      emp('pos', { position: 'Server', area: 'BOH' }),
      emp('both', { position: ' server ', area: 'foh' }),
    ];
    const r = rankCoverage(input(employees, { filters: { position: 'Server', area: 'FOH' } }));
    expect(ids(r.candidates)).toEqual(['both', 'pos', 'area', 'none']);
    expect(r.candidates[0]).toMatchObject({ position_match: true, area_match: true });
  });

  it('shows null matches when no filter is given', () => {
    const r = rankCoverage(input([emp('a')]));
    expect(r.candidates[0]).toMatchObject({ position_match: null, area_match: null });
  });

  it('2. puts fewer soft flags first', () => {
    const conflicts = [row('a', [{ type: 'time_off', source: null, status: 'pending', start_date: '2026-12-01', end_date: '2026-12-01', message: 'p' }]), row('b')];
    const r = rankCoverage(input([emp('a', { name: 'Amy' }), emp('b', { name: 'Zed' })], { conflicts }));
    expect(ids(r.candidates)).toEqual(['b', 'a']);
  });

  it('3. puts more hours left first', () => {
    const shifts = [shift('a', '2026-11-30T08:00:00Z', '2026-11-30T16:00:00Z')];
    const r = rankCoverage(input([emp('a', { name: 'Amy' }), emp('b', { name: 'Zed' })], { shifts }));
    expect(ids(r.candidates)).toEqual(['b', 'a']);
    expect(r.candidates.map((c) => c.hours_left)).toEqual([40, 32]);
  });

  it('4. puts fewer consecutive days first when the hours are equal', () => {
    const shifts = [
      shift('a', '2026-11-30T08:00:00Z', '2026-11-30T12:00:00Z'),
      shift('b', '2026-12-03T08:00:00Z', '2026-12-03T12:00:00Z'),
    ];
    const r = rankCoverage(input([emp('a', { name: 'Amy' }), emp('b', { name: 'Zed' })], { shifts }));
    expect(ids(r.candidates)).toEqual(['b', 'a']);
    expect(r.candidates.map((c) => c.consecutive_days)).toEqual([1, 2]);
  });

  it('5. sorts by name, then id, when all other keys are equal', () => {
    const r = rankCoverage(input([emp('c', { name: 'Zed' }), emp('b', { name: 'Amy' }), emp('a', { name: 'Amy' })]));
    expect(ids(r.candidates)).toEqual(['a', 'b', 'c']);
  });

  it('applies the keys in order on a mixed list', () => {
    const employees = [
      emp('cook', { name: 'Cal', position: 'Cook' }),
      emp('flagged', { name: 'Fay' }),
      emp('busy', { name: 'Bo' }),
      emp('free', { name: 'Fred' }),
      emp('off', { name: 'Olga' }),
    ];
    const conflicts = employees.map((e) => {
      if (e.id === 'flagged') return row(e.id, [{ type: 'time_off', source: null, status: 'pending', start_date: '2026-12-01', end_date: '2026-12-01', message: 'p' }]);
      if (e.id === 'off') return row(e.id, [{ type: 'time_off', source: null, status: 'approved', start_date: '2026-12-01', end_date: '2026-12-01', message: 'a' }]);
      return row(e.id);
    });
    const wide = [shift('busy', '2026-11-30T08:00:00Z', '2026-11-30T18:00:00Z')];
    const r = rankCoverage(input(employees, { conflicts, shifts: wide, filters: { position: 'Server' } }));
    expect(ids(r.candidates)).toEqual(['free', 'busy', 'flagged', 'cook']);
    expect(ids(r.excluded)).toEqual(['off']);
  });
});
