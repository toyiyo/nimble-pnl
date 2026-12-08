import { describe, it, expect } from 'vitest';
import {
  buildActualShifts,
  findAttendanceExceptions,
  findCoverageGaps,
  runAttendanceReport,
  type ActualShift,
  type ScheduledShift,
} from '../../supabase/functions/_shared/mcpAttendanceReports';
import type { LaborTimePunch } from '../../supabase/functions/_shared/labor/types';
import { makeFakeSupabase, type Row } from './helpers/fakeMcpSupabase';

const TZ = 'America/Chicago';
const RID = '11111111-1111-4111-8111-111111111111';
const ANA = 'e1111111-1111-4111-8111-111111111111';
const BO = 'e2222222-2222-4222-8222-222222222222';
const CY = 'e3333333-3333-4333-8333-333333333333';
const DI = 'e4444444-4444-4444-8444-444444444444';

const EMPLOYEES = [
  { id: ANA, restaurant_id: RID, name: 'Ana', position: 'Server', area: 'FOH', status: 'active' },
  { id: BO, restaurant_id: RID, name: 'Bo', position: 'Server', area: 'FOH', status: 'active' },
  { id: CY, restaurant_id: RID, name: 'Cy', position: 'Cook', area: 'BOH', status: 'active' },
  { id: DI, restaurant_id: RID, name: 'Di', position: 'Cook', area: 'BOH', status: 'active' },
];

/** A Chicago wall clock in December (UTC-6) as an instant. */
const L = (wall: string) => new Date(`${wall}:00-06:00`);
// Sat Dec 5, 23:00 in Chicago.
const NOW = L('2026-12-05T23:00');

function sched(id: string, employee_id: string, start: string, end: string, published = true): ScheduledShift {
  return { id, employee_id, start: L(start), end: L(end), published };
}

function worked(employee_id: string, start: string, end: string | null): ActualShift {
  const s = L(start);
  const e = end ? L(end) : NOW;
  return { employee_id, in: s, out: e, open: end === null, hours: (e.getTime() - s.getTime()) / 3_600_000, segments: [{ start: s, end: e }] };
}

function exceptions(scheduled: ScheduledShift[], actual: ActualShift[] = [], startDay = '2026-12-05', endDay = '2026-12-05') {
  return findAttendanceExceptions({ employees: EMPLOYEES, scheduled, actual, startDay, endDay, tz: TZ, now: NOW });
}

describe('findAttendanceExceptions', () => {
  it('flags late_in and early_out over the thresholds, with the minutes', () => {
    const rows = exceptions([sched('s1', ANA, '2026-12-05T10:00', '2026-12-05T16:00')], [worked(ANA, '2026-12-05T10:20', '2026-12-05T15:30')]);
    expect(rows.map((r) => [r.type, r.minutes])).toEqual([['late_in', 20], ['early_out', 30]]);
    expect(rows[0]).toMatchObject({
      date: '2026-12-05',
      employee: { id: ANA, name: 'Ana' },
      shift_id: 's1',
      scheduled_start_local: expect.stringMatching(/^2026-12-05T10:00:00/),
      actual_in_local: expect.stringMatching(/^2026-12-05T10:20:00/),
    });
  });

  it('compares the exact time with the threshold before it rounds the minutes', () => {
    // 10 min 20 s late: more than the 10 min threshold, shown as 10 minutes.
    // Exactly 10 min early out: not more than the threshold.
    const s = sched('s1', ANA, '2026-12-05T10:00', '2026-12-05T16:00');
    const a = worked(ANA, '2026-12-05T10:10', '2026-12-05T15:50');
    a.in = new Date(a.in.getTime() + 20_000);
    const rows = exceptions([s], [a]);
    expect(rows.map((r) => [r.type, r.minutes])).toEqual([['late_in', 10]]);
  });

  it('flags early_in and late_out, and not a change inside the thresholds', () => {
    const rows = exceptions(
      [sched('s1', ANA, '2026-12-05T10:00', '2026-12-05T16:00'), sched('s2', BO, '2026-12-05T10:00', '2026-12-05T16:00')],
      [worked(ANA, '2026-12-05T09:45', '2026-12-05T16:45'), worked(BO, '2026-12-05T10:10', '2026-12-05T16:30')],
    );
    expect(rows.map((r) => [r.employee.name, r.type, r.minutes])).toEqual([
      ['Ana', 'early_in', 15],
      ['Ana', 'late_out', 45],
    ]);
  });

  it('flags no_show only after the grace time of the start', () => {
    const rows = exceptions([
      sched('s1', BO, '2026-12-05T17:00', '2026-12-05T21:00'),
      sched('s2', CY, '2026-12-05T22:55', '2026-12-06T02:00'),
    ]);
    expect(rows.map((r) => [r.type, r.shift_id])).toEqual([['no_show', 's1']]);
  });

  it('keys an unscheduled punch near UTC midnight on the restaurant day', () => {
    // 19:00 in Chicago is 01:00 UTC of the next day.
    const rows = exceptions([], [worked(DI, '2026-12-05T19:00', null)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: 'unscheduled_punch', date: '2026-12-05', open: true, actual_out_local: null });
  });

  it('flags late_out on an open shift 30 min past the end, and never early_out on an open shift', () => {
    const rows = exceptions(
      [sched('s1', ANA, '2026-12-05T15:00', '2026-12-05T22:00'), sched('s2', BO, '2026-12-05T18:00', '2026-12-06T01:00')],
      [worked(ANA, '2026-12-05T15:00', null), worked(BO, '2026-12-05T18:00', null)],
    );
    expect(rows.map((r) => [r.employee.name, r.type, r.minutes])).toEqual([['Ana', 'late_out', 60]]);
  });

  it('flags long_day over 10 h, and not exactly 10 h', () => {
    const rows = exceptions([], [worked(ANA, '2026-12-05T08:00', '2026-12-05T18:30'), worked(BO, '2026-12-05T08:00', '2026-12-05T18:00')]);
    const long = rows.filter((r) => r.type === 'long_day');
    expect(long.map((r) => [r.employee.name, r.hours])).toEqual([['Ana', 10.5]]);
  });

  it('flags overtime_week over 40 h in the Monday week of the range', () => {
    const days = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
    const ana = days.map((d) => worked(ANA, `${d}T08:00`, `${d}T17:00`)); // 45 h
    const bo = days.map((d) => worked(BO, `${d}T08:00`, `${d}T16:00`)); // 40 h
    const rows = exceptions([], [...ana, ...bo], '2026-12-04', '2026-12-04').filter((r) => r.type === 'overtime_week');
    expect(rows).toEqual([expect.objectContaining({ employee: { id: ANA, name: 'Ana' }, hours: 45, week_start: '2026-11-30', date: '2026-11-30' })]);
  });

  it('leaves out the days outside the range', () => {
    const rows = exceptions([sched('s1', BO, '2026-12-04T17:00', '2026-12-04T21:00')], []);
    expect(rows).toEqual([]);
  });
});

describe('buildActualShifts', () => {
  it('groups the periods of one clock-in, without the break, and adds an open shift until now', () => {
    const p = (id: string, employee_id: string, wall: string, punch_type: LaborTimePunch['punch_type']): LaborTimePunch => ({
      id,
      employee_id,
      restaurant_id: RID,
      punch_time: L(wall).toISOString(),
      punch_type,
    });
    const punches = [
      p('p1', ANA, '2026-12-05T10:00', 'clock_in'),
      p('p2', ANA, '2026-12-05T13:00', 'break_start'),
      p('p3', ANA, '2026-12-05T13:30', 'break_end'),
      p('p4', ANA, '2026-12-05T16:00', 'clock_out'),
      p('p5', DI, '2026-12-05T19:00', 'clock_in'),
    ];
    const bounds = { start: L('2026-12-05T00:00'), end: L('2026-12-06T00:00') };
    const shifts = buildActualShifts(EMPLOYEES, punches, bounds, TZ, NOW);
    expect(shifts.map((s) => [s.employee_id, s.hours, s.open, s.segments.length])).toEqual([
      [ANA, 5.5, false, 2],
      [DI, 4, true, 1],
    ]);
    expect(shifts[0].out).toEqual(L('2026-12-05T16:00'));
  });

  it('gives one open shift when the employee is still in after a break', () => {
    const p = (id: string, wall: string, punch_type: LaborTimePunch['punch_type']): LaborTimePunch => ({
      id,
      employee_id: ANA,
      restaurant_id: RID,
      punch_time: L(wall).toISOString(),
      punch_type,
    });
    // 15:00 in, 18:00-18:30 break, still in at 23:00: 7.5 h so far.
    const punches = [
      p('p1', '2026-12-05T15:00', 'clock_in'),
      p('p2', '2026-12-05T18:00', 'break_start'),
      p('p3', '2026-12-05T18:30', 'break_end'),
    ];
    const bounds = { start: L('2026-12-05T00:00'), end: L('2026-12-06T00:00') };
    const shifts = buildActualShifts(EMPLOYEES, punches, bounds, TZ, NOW);

    expect(shifts).toHaveLength(1);
    expect(shifts[0]).toMatchObject({ employee_id: ANA, open: true, hours: 7.5, in: L('2026-12-05T15:00'), out: NOW });
    expect(shifts[0].segments).toEqual([
      { start: L('2026-12-05T15:00'), end: L('2026-12-05T18:00') },
      { start: L('2026-12-05T18:30'), end: NOW },
    ]);
  });

  it('adds no work segment while the employee is on a break', () => {
    const punches: LaborTimePunch[] = [
      { id: 'q1', employee_id: ANA, restaurant_id: RID, punch_time: L('2026-12-05T18:00').toISOString(), punch_type: 'clock_in' },
      { id: 'q2', employee_id: ANA, restaurant_id: RID, punch_time: L('2026-12-05T22:00').toISOString(), punch_type: 'break_start' },
    ];
    const bounds = { start: L('2026-12-05T00:00'), end: L('2026-12-06T00:00') };
    const shifts = buildActualShifts(EMPLOYEES, punches, bounds, TZ, NOW);

    expect(shifts).toHaveLength(1);
    expect(shifts[0].segments).toEqual([{ start: L('2026-12-05T18:00'), end: L('2026-12-05T22:00') }]);
  });
});

describe('findCoverageGaps', () => {
  const window = { start: L('2026-12-05T00:00'), end: NOW };
  const gaps = (scheduled: ScheduledShift[], actual: ActualShift[], minMinutes = 15, area: string | null = null) =>
    findCoverageGaps({ employees: EMPLOYEES, scheduled, actual, window, tz: TZ, minMinutes, area });

  it('gives a gap per area with the missing employees', () => {
    const rows = gaps(
      [
        sched('s1', ANA, '2026-12-05T17:00', '2026-12-05T21:00'),
        sched('s2', BO, '2026-12-05T17:00', '2026-12-05T21:00'),
        sched('s3', CY, '2026-12-05T17:00', '2026-12-05T21:00'),
      ],
      [worked(ANA, '2026-12-05T17:00', '2026-12-05T21:00'), worked(CY, '2026-12-05T17:00', '2026-12-05T21:00')],
    );
    expect(rows).toEqual([
      expect.objectContaining({
        area: 'FOH',
        date: '2026-12-05',
        start_local: expect.stringMatching(/^2026-12-05T17:00:00/),
        end_local: expect.stringMatching(/^2026-12-05T21:00:00/),
        minutes: 240,
        scheduled: 2,
        present: 1,
        short_by: 1,
        missing: [{ id: BO, name: 'Bo' }],
      }),
    ]);
  });

  it('counts an open shift until now and checks only the past', () => {
    const rows = gaps([sched('s1', DI, '2026-12-05T19:00', '2026-12-06T02:00')], [worked(DI, '2026-12-05T19:00', null)]);
    expect(rows).toEqual([]);
  });

  it('counts a scheduled shift with no clock-in as a gap only until now', () => {
    const [row] = gaps([sched('s1', CY, '2026-12-05T21:00', '2026-12-06T02:00')], []);
    expect(row).toMatchObject({ area: 'BOH', minutes: 120, end_local: expect.stringMatching(/^2026-12-05T23:00:00/) });
  });

  it('leaves out a gap shorter than min_minutes, and filters by area', () => {
    const scheduled = [sched('s1', ANA, '2026-12-05T17:00', '2026-12-05T21:00'), sched('s2', CY, '2026-12-05T17:00', '2026-12-05T18:00')];
    const actual = [worked(ANA, '2026-12-05T17:10', '2026-12-05T21:00')];
    expect(gaps(scheduled, actual).map((g) => g.area)).toEqual(['BOH']);
    expect(gaps(scheduled, actual, 5).map((g) => g.area)).toEqual(['BOH', 'FOH']);
    expect(gaps(scheduled, actual, 5, 'foh').map((g) => g.area)).toEqual(['FOH']);
  });
});

describe('runAttendanceReport', () => {
  const punch = (id: string, employee_id: string, wall: string, punch_type: string): Row => ({
    id,
    restaurant_id: RID,
    employee_id,
    punch_time: L(wall).toISOString(),
    punch_type,
  });
  const shift = (id: string, employee_id: string, start: string, end: string, status = 'scheduled'): Row => ({
    id,
    restaurant_id: RID,
    employee_id,
    start_time: L(start).toISOString(),
    end_time: L(end).toISOString(),
    status,
    position: 'Server',
    is_published: true,
  });

  function setup() {
    const fake = makeFakeSupabase({
      tables: {
        employees: EMPLOYEES,
        shifts: [
          shift('s1', ANA, '2026-12-05T16:00', '2026-12-05T22:00'),
          shift('s2', BO, '2026-12-05T17:00', '2026-12-05T21:00'),
          shift('s3', CY, '2026-12-05T17:00', '2026-12-05T21:00', 'cancelled'),
        ],
        time_punches: [
          punch('p1', ANA, '2026-12-05T16:20', 'clock_in'),
          punch('p2', ANA, '2026-12-05T22:00', 'clock_out'),
          punch('p3', DI, '2026-12-05T19:00', 'clock_in'),
        ],
      },
    });
    return { ...fake, ctx: { supabase: fake.supabase, restaurantId: RID, tz: TZ, now: NOW, userRole: 'manager', userId: 'user-1' } };
  }

  it('reads every page of punches past the 1000-row cap', async () => {
    // 1,200 zero-length punches of another person on Tuesday come first.
    const filler = Array.from({ length: 1200 }, (_, i) =>
      punch(`f${String(i).padStart(4, '0')}`, 'ghost', '2026-12-01T09:00', i % 2 === 0 ? 'clock_in' : 'clock_out'),
    );
    const fake = makeFakeSupabase({
      maxRows: 1000,
      tables: {
        employees: EMPLOYEES,
        shifts: [shift('s1', ANA, '2026-12-05T16:00', '2026-12-05T22:00')],
        time_punches: [
          ...filler,
          punch('p1', ANA, '2026-12-05T16:00', 'clock_in'),
          punch('p2', ANA, '2026-12-05T22:00', 'clock_out'),
        ],
      },
    });
    const ctx = { supabase: fake.supabase, restaurantId: RID, tz: TZ, now: NOW, userRole: 'manager', userId: 'user-1' };

    const res = await runAttendanceReport('get_attendance_exceptions', { start_date: '2026-12-05' }, ctx);
    if (!res.ok) throw new Error(res.error.message);
    // Ana worked her shift: no no_show.
    expect((res.data as { counts: Record<string, number> }).counts.no_show ?? 0).toBe(0);
    expect(fake.recorded.reads.filter((r) => r.table === 'time_punches')).toHaveLength(2);
  });

  it('ignores a saved clock-out after now: the shift stays open', async () => {
    const fake = makeFakeSupabase({
      tables: {
        employees: EMPLOYEES,
        shifts: [shift('s1', ANA, '2026-12-05T09:00', '2026-12-05T17:00')],
        time_punches: [
          punch('p1', ANA, '2026-12-05T09:00', 'clock_in'),
          punch('p2', ANA, '2026-12-05T18:00', 'clock_out'),
        ],
      },
    });
    const ctx = { supabase: fake.supabase, restaurantId: RID, tz: TZ, now: L('2026-12-05T14:00'), userRole: 'manager', userId: 'user-1' };
    const res = await runAttendanceReport('get_attendance_exceptions', { start_date: '2026-12-05' }, ctx);
    if (!res.ok) throw new Error(res.error.message);
    expect((res.data as { exceptions: unknown[] }).exceptions).toEqual([]);
  });

  it('reads the day and gives the exceptions with the tz and the counts', async () => {
    const { ctx } = setup();
    const res = await runAttendanceReport('get_attendance_exceptions', { start_date: '2026-12-05' }, ctx);
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data).toMatchObject({
      tz: TZ,
      start_date: '2026-12-05',
      end_date: '2026-12-05',
      counts: { late_in: 1, no_show: 1, unscheduled_punch: 1 },
      truncated: false,
    });
  });

  it('filters by employee_id', async () => {
    const { ctx } = setup();
    const res = await runAttendanceReport('get_attendance_exceptions', { start_date: '2026-12-05', employee_id: BO }, ctx);
    if (!res.ok) throw new Error(res.error.message);
    expect((res.data.exceptions as Row[]).map((r) => r.type)).toEqual(['no_show']);
  });

  it('uses today in the restaurant zone by default and refuses a bad range', async () => {
    const { ctx } = setup();
    const res = await runAttendanceReport('get_coverage_gaps', {}, ctx);
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data.start_date).toBe('2026-12-05');
    expect(res.data.by_area).toMatchObject({ FOH: { gaps: 2 } });
    const long = await runAttendanceReport('get_attendance_exceptions', { start_date: '2026-11-01', end_date: '2026-12-05' }, ctx);
    expect(long.ok ? null : long.error.code).toBe('INVALID_ARGUMENTS');
    const back = await runAttendanceReport('get_coverage_gaps', { start_date: '2026-12-05', end_date: '2026-12-04' }, ctx);
    expect(back.ok ? null : back.error.code).toBe('INVALID_ARGUMENTS');
    const min = await runAttendanceReport('get_coverage_gaps', { min_minutes: 0 }, ctx);
    expect(min.ok ? null : min.error.code).toBe('INVALID_ARGUMENTS');
  });
});

describe('missing clock-out', () => {
  const p = (id: string, employee_id: string, wall: string, punch_type: LaborTimePunch['punch_type']): LaborTimePunch => ({
    id, employee_id, restaurant_id: RID, punch_time: L(wall).toISOString(), punch_type,
  });

  it('gives a worked shift with missing_clock_out for a clock-in older than 16 h with no clock-out', () => {
    const punches = [p('p1', ANA, '2026-12-04T10:00', 'clock_in')];
    const bounds = { start: L('2026-12-04T00:00'), end: L('2026-12-06T00:00') };
    const shifts = buildActualShifts(EMPLOYEES, punches, bounds, TZ, NOW);
    expect(shifts).toHaveLength(1);
    expect(shifts[0]).toMatchObject({ employee_id: ANA, in: L('2026-12-04T10:00'), open: false, missing_clock_out: true, hours: 0 });
  });

  it('reports missing_clock_out, not no_show, for a scheduled shift with a clock-in and no clock-out', () => {
    const punches = [p('p1', ANA, '2026-12-04T09:55', 'clock_in')];
    const bounds = { start: L('2026-12-04T00:00'), end: L('2026-12-06T00:00') };
    const actual = buildActualShifts(EMPLOYEES, punches, bounds, TZ, NOW);
    const rows = exceptions([sched('s1', ANA, '2026-12-04T10:00', '2026-12-04T16:00')], actual, '2026-12-04', '2026-12-04');
    expect(rows.map((r) => [r.type, r.shift_id])).toEqual([['missing_clock_out', 's1']]);
    expect(rows[0].actual_in_local).toMatch(/^2026-12-04T09:55:00/);
  });

  it('gives one missing_clock_out shift, with the work before the break, for a break and no clock-out', () => {
    // 10:00 in, 12:00-12:30 break, no clock-out, older than 16 h.
    const punches = [
      p('p1', ANA, '2026-12-04T10:00', 'clock_in'),
      p('p2', ANA, '2026-12-04T12:00', 'break_start'),
      p('p3', ANA, '2026-12-04T12:30', 'break_end'),
    ];
    const bounds = { start: L('2026-12-04T00:00'), end: L('2026-12-06T00:00') };
    const actual = buildActualShifts(EMPLOYEES, punches, bounds, TZ, NOW);
    expect(actual).toHaveLength(1);
    expect(actual[0]).toMatchObject({ in: L('2026-12-04T10:00'), missing_clock_out: true, open: false, hours: 2 });
    expect(actual[0].segments).toEqual([{ start: L('2026-12-04T10:00'), end: L('2026-12-04T12:00') }]);
    const rows = exceptions([sched('s1', ANA, '2026-12-04T10:00', '2026-12-04T16:00')], actual, '2026-12-04', '2026-12-04');
    expect(rows.map((r) => [r.type, r.shift_id])).toEqual([['missing_clock_out', 's1']]);
  });

  it('reports an unscheduled missed clock-out as missing_clock_out with no shift', () => {
    const actual = buildActualShifts(EMPLOYEES, [p('p1', BO, '2026-12-04T10:00', 'clock_in')], { start: L('2026-12-04T00:00'), end: L('2026-12-06T00:00') }, TZ, NOW);
    const rows = exceptions([], actual, '2026-12-04', '2026-12-04');
    expect(rows.map((r) => [r.type, r.shift_id])).toEqual([['missing_clock_out', null]]);
  });
});

describe('unpublished shifts', () => {
  it('gives no no_show for an unpublished shift with no punch', () => {
    const rows = exceptions([sched('s1', BO, '2026-12-05T17:00', '2026-12-05T21:00', false)]);
    expect(rows).toEqual([]);
  });

  it('leaves an unpublished shift out of the coverage gaps', () => {
    const gaps = findCoverageGaps({
      employees: EMPLOYEES,
      scheduled: [sched('s1', BO, '2026-12-05T17:00', '2026-12-05T21:00', false)],
      actual: [],
      window: { start: L('2026-12-05T00:00'), end: NOW },
      tz: TZ,
      minMinutes: 15,
    });
    expect(gaps).toEqual([]);
  });
});

describe('attendance reads', () => {
  const shiftRow = (i: number, restaurant_id = RID): Row => ({
    id: `s${String(i).padStart(5, '0')}`,
    restaurant_id,
    employee_id: BO,
    start_time: L('2026-12-05T17:00').toISOString(),
    end_time: L('2026-12-05T21:00').toISOString(),
    status: 'scheduled',
    position: 'Server',
    is_published: true,
  });

  it('reads every page of shifts past the 1000-row cap', async () => {
    const fake = makeFakeSupabase({
      maxRows: 1000,
      tables: { employees: EMPLOYEES, shifts: Array.from({ length: 1001 }, (_, i) => shiftRow(i)), time_punches: [] },
    });
    const ctx = { supabase: fake.supabase, restaurantId: RID, tz: TZ, now: NOW, userRole: 'manager', userId: 'user-1' };
    const res = await runAttendanceReport('get_attendance_exceptions', { start_date: '2026-12-05' }, ctx);
    if (!res.ok) throw new Error(res.error.message);
    expect((res.data as { counts: Record<string, number> }).counts.no_show).toBe(1001);
  });

  it('never reads a shift of another restaurant', async () => {
    const OTHER = '99999999-9999-4999-8999-999999999999';
    const fake = makeFakeSupabase({ tables: { employees: EMPLOYEES, shifts: [shiftRow(1, OTHER)], time_punches: [] } });
    const ctx = { supabase: fake.supabase, restaurantId: RID, tz: TZ, now: NOW, userRole: 'manager', userId: 'user-1' };
    const res = await runAttendanceReport('get_attendance_exceptions', { start_date: '2026-12-05' }, ctx);
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data.count).toBe(0);
  });
});

describe('a split shift worked straight through', () => {
  it('matches one worked shift to both scheduled shifts, with no no_show and no false late_out or early_in', () => {
    const rows = exceptions(
      [sched('s1', ANA, '2026-12-05T10:00', '2026-12-05T14:00'), sched('s2', ANA, '2026-12-05T17:00', '2026-12-05T21:00')],
      [worked(ANA, '2026-12-05T10:00', '2026-12-05T21:00')],
    );
    expect(rows.map((r) => r.type)).toEqual(['long_day']);
  });

  it('checks the clock-in against the first shift and the clock-out against the last shift', () => {
    const rows = exceptions(
      [sched('s1', ANA, '2026-12-05T10:00', '2026-12-05T14:00'), sched('s2', ANA, '2026-12-05T17:00', '2026-12-05T21:00')],
      [worked(ANA, '2026-12-05T10:30', '2026-12-05T20:00')],
    );
    expect(rows.map((r) => [r.type, r.shift_id, r.minutes])).toEqual([
      ['late_in', 's1', 30],
      ['early_out', 's2', 60],
    ]);
  });

  it('still gives each of two worked shifts to its own scheduled shift', () => {
    const rows = exceptions(
      [sched('s1', ANA, '2026-12-05T10:00', '2026-12-05T14:00'), sched('s2', ANA, '2026-12-05T17:00', '2026-12-05T21:00')],
      [worked(ANA, '2026-12-05T10:00', '2026-12-05T14:00'), worked(ANA, '2026-12-05T17:40', '2026-12-05T21:00')],
    );
    expect(rows.map((r) => [r.type, r.shift_id, r.minutes])).toEqual([['late_in', 's2', 40]]);
  });
});

describe('an overnight shift into a Monday range', () => {
  const punchRow = (id: string, employee_id: string, wall: string, punch_type: string): Row => ({
    id, restaurant_id: RID, employee_id, punch_time: L(wall).toISOString(), punch_type,
  });
  const shiftRow = (id: string, employee_id: string, start: string, end: string): Row => ({
    id, restaurant_id: RID, employee_id, start_time: L(start).toISOString(), end_time: L(end).toISOString(),
    status: 'scheduled', position: 'Cook', is_published: true,
  });
  const run = (now: Date, punches: Row[]) => {
    const fake = makeFakeSupabase({
      tables: {
        employees: EMPLOYEES,
        shifts: [shiftRow('s1', CY, '2026-12-06T22:00', '2026-12-07T06:00')],
        time_punches: punches,
      },
    });
    const ctx = { supabase: fake.supabase, restaurantId: RID, tz: TZ, now, userRole: 'manager', userId: 'user-1' };
    return runAttendanceReport('get_coverage_gaps', { start_date: '2026-12-07' }, ctx);
  };

  it('reads the Sunday clock-in, so a worker who stays past midnight is not a gap', async () => {
    const res = await run(L('2026-12-07T08:00'), [
      punchRow('p1', CY, '2026-12-06T21:58', 'clock_in'),
      punchRow('p2', CY, '2026-12-07T06:02', 'clock_out'),
    ]);
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data.count).toBe(0);
  });

  it('gives a gap with no punch: the control for the two cases above', async () => {
    const res = await run(L('2026-12-07T08:00'), []);
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data.count).toBeGreaterThan(0);
  });

  it('counts a worker who clocked in on Sunday and is still in as present', async () => {
    const res = await run(L('2026-12-07T03:00'), [punchRow('p1', CY, '2026-12-06T21:58', 'clock_in')]);
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data.count).toBe(0);
  });
});

describe('get_coverage_gaps edges', () => {
  const shiftRow = (id: string, employee_id: string, start: string, end: string): Row => ({
    id, restaurant_id: RID, employee_id, start_time: L(start).toISOString(), end_time: L(end).toISOString(),
    status: 'scheduled', position: 'Cook', is_published: true,
  });

  it('matches a clock-in before midnight to a shift of the next day, outside the range', async () => {
    const punchRow = (id: string, wall: string, punch_type: string): Row => ({
      id, employee_id: ANA, restaurant_id: RID, punch_time: L(wall).toISOString(), punch_type,
    });
    const fake = makeFakeSupabase({
      tables: {
        employees: EMPLOYEES,
        shifts: [shiftRow('s1', ANA, '2026-12-05T00:00', '2026-12-05T08:00')],
        time_punches: [punchRow('p1', '2026-12-04T23:55', 'clock_in'), punchRow('p2', '2026-12-05T08:00', 'clock_out')],
      },
    });
    const ctx = { supabase: fake.supabase, restaurantId: RID, tz: TZ, now: NOW, userRole: 'manager', userId: 'user-1' };
    const res = await runAttendanceReport('get_attendance_exceptions', { start_date: '2026-12-04' }, ctx);
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data.exceptions).toEqual([]);
  });

  it('gives a summary for an area whose name is an Object property', async () => {
    const fake = makeFakeSupabase({
      tables: {
        employees: [{ ...EMPLOYEES[0], area: 'constructor' }],
        shifts: [shiftRow('s1', ANA, '2026-12-04T10:00', '2026-12-04T12:00')],
        time_punches: [],
      },
    });
    const ctx = { supabase: fake.supabase, restaurantId: RID, tz: TZ, now: NOW, userRole: 'manager', userId: 'user-1' };
    const res = await runAttendanceReport('get_coverage_gaps', { start_date: '2026-12-04' }, ctx);
    if (!res.ok) throw new Error(res.error.message);
    const byArea = res.data.by_area as Record<string, { gaps: number; short_minutes: number }>;
    expect(Object.prototype.hasOwnProperty.call(byArea, 'constructor')).toBe(true);
    expect(byArea.constructor).toEqual({ gaps: 1, short_minutes: 120 });
  });

  it('counts a gap that ends at midnight with its full length', async () => {
    const fake = makeFakeSupabase({
      tables: {
        employees: EMPLOYEES,
        shifts: [shiftRow('s1', ANA, '2026-12-04T23:45', '2026-12-05T00:00')],
        time_punches: [],
      },
    });
    const ctx = { supabase: fake.supabase, restaurantId: RID, tz: TZ, now: NOW, userRole: 'manager', userId: 'user-1' };
    const res = await runAttendanceReport('get_coverage_gaps', { start_date: '2026-12-04', min_minutes: 15 }, ctx);
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data.count).toBe(1);
    expect((res.data.gaps as Row[])[0].minutes).toBe(15);
  });
});

describe('get_attendance_exceptions with employee_id', () => {
  it('sends the employee filter to the shift read and the punch read', async () => {
    const fake = makeFakeSupabase({ tables: { employees: EMPLOYEES, shifts: [], time_punches: [] } });
    const ctx = { supabase: fake.supabase, restaurantId: RID, tz: TZ, now: NOW, userRole: 'manager', userId: 'user-1' };
    const res = await runAttendanceReport('get_attendance_exceptions', { start_date: '2026-12-05', employee_id: BO }, ctx);
    if (!res.ok) throw new Error(res.error.message);
    for (const table of ['shifts', 'time_punches']) {
      const reads = fake.recorded.reads.filter((r) => r.table === table);
      expect(reads.length).toBeGreaterThan(0);
      for (const read of reads) expect(read.filters).toContainEqual(['eq', 'employee_id', BO]);
    }
  });
});
