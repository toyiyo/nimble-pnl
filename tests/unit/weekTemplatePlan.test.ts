import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildTemplateEntry,
  compareTimestamps,
  planWeek,
  templateWeekBounds,
  type PlanShift,
  type TemplateSnapshot,
  type WeekPlan,
  type WeekPlanInput,
  type WrittenEntry,
} from '../../supabase/functions/_shared/weekTemplatePlan';

const TZ = 'America/Chicago';
const MONDAY = '2026-12-21';
const E1 = 'e1111111-1111-4111-8111-111111111111';
const E2 = 'e2222222-2222-4222-8222-222222222222';
const APPLIED_AT = '2026-12-10T12:00:00.123456+00:00';

function snap(over: Partial<TemplateSnapshot> = {}): TemplateSnapshot {
  return {
    day_offset: 0,
    start_time: '09:00:00',
    end_time: '17:00:00',
    break_duration: 30,
    position: 'Server',
    employee_id: E1,
    employee_name: 'Ana',
    notes: null,
    ...over,
  };
}

// 09:00-17:00 America/Chicago on Monday 2026-12-21 (CST, UTC-6).
const MON_START = '2026-12-21T15:00:00+00:00';
const MON_END = '2026-12-21T23:00:00+00:00';

let nextId = 0;
function shift(over: Partial<PlanShift> = {}): PlanShift {
  nextId += 1;
  return {
    id: `s${String(nextId).padStart(7, '0')}-0000-4000-8000-000000000000`,
    employee_id: E1,
    start_time: MON_START,
    end_time: MON_END,
    break_duration: 30,
    position: 'Server',
    notes: null,
    status: 'scheduled',
    locked: false,
    is_published: false,
    created_at: '2026-12-01T10:00:00.000001+00:00',
    updated_at: '2026-12-01T10:00:00.000001+00:00',
    ...over,
  };
}

function input(over: Partial<WeekPlanInput> = {}): WeekPlanInput {
  return {
    monday: MONDAY,
    tz: TZ,
    mode: 'replace',
    timeOff: 'skip',
    template: [snap()],
    shifts: [],
    punchedShiftIds: [],
    tradedShiftIds: [],
    timeOffs: [],
    employees: [
      { id: E1, name: 'Ana', is_active: true },
      { id: E2, name: 'Ben', is_active: true },
    ],
    lastApply: null,
    ...over,
  };
}

function opCount(plan: WeekPlan): number {
  return plan.operations.delete.length + plan.operations.change.length + plan.operations.insert.length;
}

/** The week after the executor runs the plan: deletes, changes, inserts with new ids. */
function applyPlan(shifts: PlanShift[], plan: WeekPlan): PlanShift[] {
  const del = new Set(plan.operations.delete);
  const chg = new Map(plan.operations.change.map((c) => [c.id, c]));
  const out = shifts
    .filter((s) => !del.has(s.id))
    .map((s) => {
      const c = chg.get(s.id);
      return c ? { ...s, ...c, updated_at: APPLIED_AT } : s;
    });
  for (const ins of plan.operations.insert) {
    out.push(shift({ ...ins, created_at: APPLIED_AT, updated_at: APPLIED_AT }));
  }
  return out;
}

describe('weekTemplatePlan time math', () => {
  it('gives the week bounds in the restaurant time zone', () => {
    expect(templateWeekBounds(MONDAY, TZ)).toEqual({
      start: '2026-12-21T06:00:00.000Z',
      end: '2026-12-28T05:59:59.999Z',
    });
  });

  it('wraps an end at or before the start to the next day', () => {
    const entry = buildTemplateEntry(snap({ start_time: '22:00', end_time: '02:00' }), MONDAY, TZ);
    expect(entry).toEqual({ kind: 'ok', day: MONDAY, start_time: '2026-12-22T04:00:00.000Z', end_time: '2026-12-22T08:00:00.000Z' });
  });

  it('marks a bad day offset and a bad time', () => {
    expect(buildTemplateEntry(snap({ day_offset: 7 }), MONDAY, TZ)).toEqual({ kind: 'bad_day' });
    expect(buildTemplateEntry(snap({ start_time: '25:00' }), MONDAY, TZ)).toEqual({ kind: 'invalid_time' });
  });

  it('resolves a DST gap like Postgres AT TIME ZONE', () => {
    // 2027-03-14 02:30 does not exist in America/Chicago. Monday is 2027-03-08.
    const entry = buildTemplateEntry(snap({ day_offset: 6, start_time: '02:30', end_time: '04:00' }), '2027-03-08', TZ);
    expect(entry).toEqual({ kind: 'ok', day: '2027-03-14', start_time: '2027-03-14T08:30:00.000Z', end_time: '2027-03-14T09:00:00.000Z' });
  });

  it('skips an entry with no length after a DST gap', () => {
    // On 2027-03-14, 02:00 resolves to 08:00Z (CST) and 03:00 is 08:00Z (CDT).
    const entry = buildTemplateEntry(snap({ day_offset: 6, start_time: '02:00', end_time: '03:00' }), '2027-03-08', TZ);
    expect(entry).toEqual({ kind: 'dst_no_length', day: '2027-03-14' });
    const gap = snap({ day_offset: 6, start_time: '02:00', end_time: '03:00' });
    const plan = planWeek(input({ monday: '2027-03-08', template: [snap(), gap] }));
    expect(plan.skip).toEqual([expect.objectContaining({ index: 1, reason: 'dst_no_length', day: '2027-03-14' })]);
    expect(plan.operations.insert).toHaveLength(1);
  });

  it('keeps the unpinned shifts of a slot whose entry has no length after a DST gap', () => {
    // Sunday 2027-03-14 10:00-14:00 CDT. The gap entry skips, so replace must not delete this shift.
    const sunday = shift({ start_time: '2027-03-14T15:00:00+00:00', end_time: '2027-03-14T19:00:00+00:00' });
    const gap = snap({ day_offset: 6, start_time: '02:00', end_time: '03:00' });
    const plan = planWeek(input({ monday: '2027-03-08', template: [snap(), gap], shifts: [sunday] }));
    expect(plan.skip).toEqual([expect.objectContaining({ reason: 'dst_no_length' })]);
    expect(plan.operations.delete).toEqual([]);
    expect(plan.operations.change).toEqual([]);
    expect(plan.operations.insert).toHaveLength(1);
  });

  it('rejects a template with no entry that resolves to a shift in the week', () => {
    const gap = snap({ day_offset: 6, start_time: '02:00', end_time: '03:00' });
    const sunday = shift({ start_time: '2027-03-14T15:00:00+00:00', end_time: '2027-03-14T19:00:00+00:00' });
    expect(() => planWeek(input({ monday: '2027-03-08', template: [gap], shifts: [sunday] }))).toThrow('no entry');
    expect(() => planWeek(input({ template: [snap({ day_offset: 7 })], shifts: [shift()] }))).toThrow('no entry');
    expect(() => planWeek(input({ mode: 'fill_gaps', template: [snap({ day_offset: -1 })] }))).toThrow('no entry');
  });

  it('accepts a legacy template with a bad day offset next to a valid entry', () => {
    const plan = planWeek(input({ template: [snap({ day_offset: 7 }), snap()] }));
    expect(plan.operations.insert).toHaveLength(1);
  });

  it('places a shift in the DST repeat hour at the smaller UTC offset, like Postgres', () => {
    // 2026-11-01 01:30 happens twice in America/Chicago. Monday is 2026-10-26.
    const entry = buildTemplateEntry(snap({ day_offset: 6, start_time: '01:30', end_time: '03:00' }), '2026-10-26', TZ);
    expect(entry).toEqual({ kind: 'ok', day: '2026-11-01', start_time: '2026-11-01T07:30:00.000Z', end_time: '2026-11-01T09:00:00.000Z' });
  });
});

describe('compareTimestamps', () => {
  it('keeps microseconds', () => {
    expect(compareTimestamps('2026-12-10T12:00:00.123457+00:00', APPLIED_AT)).toBe(1);
    expect(compareTimestamps(APPLIED_AT, '2026-12-10T12:00:00.123456Z')).toBe(0);
    expect(compareTimestamps('2026-12-10T06:00:00.1+00:00', '2026-12-10T12:00:00.1+06:00')).toBe(0);
    expect(compareTimestamps('2026-12-10T12:00:00+00:00', APPLIED_AT)).toBe(-1);
  });
});

describe('planWeek replace', () => {
  it('inserts into an empty slot', () => {
    const plan = planWeek(input());
    expect(plan.mode).toBe('replace');
    expect(plan.operations.insert).toEqual([
      { employee_id: E1, start_time: '2026-12-21T15:00:00.000Z', end_time: '2026-12-21T23:00:00.000Z', break_duration: 30, position: 'Server', notes: null, post_for_trade: false },
    ]);
    expect(plan.operations.slots).toEqual([`${E1}:${MONDAY}`]);
    expect(plan.holiday_hours).toBe('not_tracked');
    expect(plan.last_apply).toBeNull();
  });

  it('keeps an equal shift with no operation', () => {
    const s = shift();
    const plan = planWeek(input({ shifts: [s] }));
    expect(opCount(plan)).toBe(0);
    expect(plan.operations.slots).toEqual([`${E1}:${MONDAY}`]);
  });

  it('uses IS DISTINCT FROM for the equality tuple', () => {
    const cases: Array<[Partial<TemplateSnapshot>, Partial<PlanShift>]> = [
      [{ notes: null }, { notes: '' }],
      [{ notes: '' }, { notes: null }],
      [{ break_duration: 0 }, { break_duration: null }],
      [{ position: 'Server' }, { position: 'Cook' }],
      [{ end_time: '17:30:00' }, {}],
    ];
    for (const [tmpl, row] of cases) {
      const s = shift(row);
      const plan = planWeek(input({ template: [snap(tmpl)], shifts: [s] }));
      expect(plan.operations.change.map((c) => c.id)).toEqual([s.id]);
      expect(plan.operations.delete).toEqual([]);
      expect(plan.operations.insert).toEqual([]);
    }
  });

  it('changes an unequal unpinned shift in place and deletes the extras', () => {
    const a = shift({ start_time: '2026-12-21T14:00:00+00:00' });
    const b = shift({ start_time: '2026-12-21T20:00:00+00:00' });
    const plan = planWeek(input({ shifts: [b, a] }));
    expect(plan.operations.change).toEqual([
      { id: a.id, start_time: '2026-12-21T15:00:00.000Z', end_time: '2026-12-21T23:00:00.000Z', break_duration: 30, position: 'Server', notes: null },
    ]);
    expect(plan.operations.delete).toEqual([b.id]);
    expect(plan.change).toEqual([expect.objectContaining({ shift_id: a.id, employee_id: E1, day: MONDAY })]);
    expect(plan.delete).toEqual([expect.objectContaining({ shift_id: b.id, employee_id: E1, day: MONDAY })]);
  });

  it('deletes unpinned shifts in a slot the template does not want', () => {
    const other = shift({ employee_id: E2 });
    const plan = planWeek(input({ shifts: [other] }));
    expect(plan.operations.delete).toEqual([other.id]);
  });

  it('leaves shifts outside the week alone', () => {
    const before = shift({ start_time: '2026-12-20T15:00:00+00:00', end_time: '2026-12-20T23:00:00+00:00' });
    const plan = planWeek(input({ shifts: [before] }));
    expect(plan.operations.delete).toEqual([]);
    expect(plan.expected.shifts).toEqual([{ id: before.id, updated_at: before.updated_at }]);
  });

  it('never touches a cancelled shift (TLA+ PairsCancelled)', () => {
    const cancelled = shift({ status: 'cancelled' });
    const plan = planWeek(input({ shifts: [cancelled] }));
    expect(plan.operations.delete).toEqual([]);
    expect(plan.operations.change).toEqual([]);
    expect(plan.operations.insert).toHaveLength(1);
    const unequalCancelled = shift({ status: 'cancelled', position: 'Cook' });
    const plan2 = planWeek(input({ shifts: [unequalCancelled] }));
    expect(plan2.operations.change).toEqual([]);
    expect(plan2.operations.insert).toHaveLength(1);
  });

  it('skips an entry that meets a pinned shift and keeps the pinned shift (TLA+ NoProtCheck)', () => {
    const reasons: Array<[Partial<PlanShift>, 'locked' | 'has_punch' | 'in_trade', 'punch' | 'trade' | null]> = [
      [{ locked: true }, 'locked', null],
      [{}, 'has_punch', 'punch'],
      [{}, 'in_trade', 'trade'],
    ];
    for (const [row, reason, kind] of reasons) {
      const pinned = shift({ ...row, position: 'Cook' });
      const extra = shift({ start_time: '2026-12-21T20:00:00+00:00', end_time: '2026-12-21T23:30:00+00:00' });
      const plan = planWeek(input({
        shifts: [pinned, extra],
        punchedShiftIds: kind === 'punch' ? [pinned.id] : [],
        tradedShiftIds: kind === 'trade' ? [pinned.id] : [],
      }));
      expect(plan.skip).toEqual([expect.objectContaining({ index: 0, reason, shift_id: pinned.id })]);
      expect(plan.operations.change).toEqual([]);
      expect(plan.operations.insert).toEqual([]);
      expect(plan.operations.delete).toEqual([extra.id]);
    }
  });

  it('never deletes a pinned shift in an unwanted slot', () => {
    const pinned = shift({ employee_id: E2, locked: true });
    const plan = planWeek(input({ shifts: [pinned] }));
    expect(plan.operations.delete).toEqual([]);
  });

  it('skips an inactive or unknown employee and deletes the unpinned shifts of that slot', () => {
    const s = shift({ position: 'Cook' });
    const plan = planWeek(input({ shifts: [s], employees: [{ id: E1, name: 'Ana', is_active: false }] }));
    expect(plan.skip).toEqual([expect.objectContaining({ reason: 'employee_inactive' })]);
    expect(plan.operations.delete).toEqual([s.id]);
    expect(plan.expected.employees).toEqual([{ id: E1, is_active: false }]);
    const plan2 = planWeek(input({ employees: [] }));
    expect(plan2.skip).toEqual([expect.objectContaining({ reason: 'employee_inactive' })]);
  });

  it('skips a time-off day with time_off skip and posts a trade with time_off trade', () => {
    const off = { id: 't1', employee_id: E1, start_date: '2026-12-21', end_date: '2026-12-22', updated_at: '2026-12-02T00:00:00.5+00:00' };
    const s = shift({ position: 'Cook' });
    const skipPlan = planWeek(input({ shifts: [s], timeOffs: [off] }));
    expect(skipPlan.skip).toEqual([expect.objectContaining({ reason: 'time_off' })]);
    expect(skipPlan.operations.delete).toEqual([s.id]);
    expect(skipPlan.flags.time_off_cover).toEqual([expect.objectContaining({ shift_id: s.id })]);
    expect(skipPlan.expected.time_off).toEqual([{ id: 't1', updated_at: off.updated_at }]);

    const tradePlan = planWeek(input({ timeOff: 'trade', timeOffs: [off] }));
    expect(tradePlan.skip).toEqual([]);
    expect(tradePlan.operations.insert).toEqual([expect.objectContaining({ post_for_trade: true })]);
  });

  it('skips an insert that overlaps a kept shift of the employee', () => {
    const overnight = shift({
      start_time: '2026-12-21T05:00:00+00:00', // Sunday 23:00 local
      end_time: '2026-12-21T16:00:00+00:00',
      locked: true,
    });
    const plan = planWeek(input({ shifts: [overnight] }));
    expect(plan.skip).toEqual([expect.objectContaining({ reason: 'overlaps_existing_shift' })]);
    expect(plan.operations.insert).toEqual([]);
  });

  it('pairs split shifts in one slot', () => {
    const tmpl = [snap({ start_time: '08:00', end_time: '11:00' }), snap({ start_time: '17:00', end_time: '21:00' })];
    const plan = planWeek(input({ template: tmpl }));
    expect(plan.operations.insert).toHaveLength(2);
    const plan2 = planWeek(input({ template: tmpl, shifts: applyPlan([], plan) }));
    expect(opCount(plan2)).toBe(0);
  });
});

describe('planWeek fill_gaps', () => {
  it('accepts merge as an alias', () => {
    expect(planWeek(input({ mode: 'merge' })).mode).toBe('fill_gaps');
  });

  it('keeps rows and inserts only into free time (TLA+ FillOverwrites)', () => {
    const unequal = shift({ position: 'Cook' });
    const plan = planWeek(input({ mode: 'fill_gaps', shifts: [unequal], template: [snap(), snap({ employee_id: E2 })] }));
    expect(plan.operations.delete).toEqual([]);
    expect(plan.operations.change).toEqual([]);
    expect(plan.operations.insert.map((i) => i.employee_id)).toEqual([E2]);
    expect(plan.skip).toEqual([expect.objectContaining({ employee_id: E1, reason: 'overlaps_existing_shift' })]);
  });

  it('inserts next to a shift that does not overlap', () => {
    const morning = shift({ start_time: '2026-12-21T12:00:00+00:00', end_time: '2026-12-21T14:00:00+00:00' });
    const plan = planWeek(input({ mode: 'fill_gaps', shifts: [morning] }));
    expect(plan.operations.insert).toHaveLength(1);
    expect(plan.operations.delete).toEqual([]);
  });

  it('skips a candidate that overlaps an insert the plan already accepts', () => {
    // On 2027-03-14, 01:30-02:30 resolves to 07:30-08:30Z and 03:00-04:00 to 08:00-09:00Z.
    const early = snap({ day_offset: 6, start_time: '01:30', end_time: '02:30' });
    const late = snap({ day_offset: 6, start_time: '03:00', end_time: '04:00' });
    const plan = planWeek(input({ mode: 'fill_gaps', monday: '2027-03-08', template: [early, late] }));
    expect(plan.operations.insert).toEqual([expect.objectContaining({ start_time: '2027-03-14T07:30:00.000Z' })]);
    expect(plan.skip).toEqual([expect.objectContaining({ index: 1, reason: 'overlaps_existing_shift' })]);
    expect(plan.skip[0].shift_id).toBeUndefined();
  });

  it('inserts adjacent template shifts of one employee', () => {
    const tmpl = [snap({ start_time: '08:00', end_time: '12:00' }), snap({ start_time: '12:00', end_time: '16:00' })];
    const plan = planWeek(input({ mode: 'fill_gaps', template: tmpl }));
    expect(plan.operations.insert).toHaveLength(2);
    expect(plan.skip).toEqual([]);
  });

  it('keeps an equal shift without a skip', () => {
    const plan = planWeek(input({ mode: 'fill_gaps', shifts: [shift()] }));
    expect(plan.skip).toEqual([]);
    expect(opCount(plan)).toBe(0);
  });
});

/** The `written` entry of a shift: the edit tuple as the last apply stored it. */
function written(s: PlanShift, over: Partial<WrittenEntry> = {}): WrittenEntry {
  return {
    id: s.id,
    start_time: s.start_time,
    end_time: s.end_time,
    break_duration: s.break_duration,
    position: s.position,
    notes: s.notes,
    ...over,
  };
}

describe('planWeek flags, notify and expected', () => {
  it('flags a shift whose edit tuple differs from the last apply (TLA+ FlagsSkipChanges)', () => {
    const edited = shift({ position: 'Cook' });
    const same = shift({ employee_id: E2 });
    const lastApply = { applied_at: APPLIED_AT, slots: [], written: [written(edited, { position: 'Server' }), written(same)] };
    const plan = planWeek(input({ shifts: [edited, same], lastApply }));
    expect(plan.operations.change.map((c) => c.id)).toEqual([edited.id]);
    expect(plan.operations.delete).toEqual([same.id]);
    expect(plan.flags.edited_after_apply.map((f) => f.shift_id)).toEqual([edited.id]);
    expect(plan.last_apply).toEqual({ applied_at: APPLIED_AT });
  });

  it('does not flag a publish or an unpublish: updated_at is later, the tuple is equal', () => {
    const published = shift({ employee_id: E2, is_published: true, updated_at: '2026-12-11T09:00:00.000001+00:00' });
    const unpublished = shift({ employee_id: E2, start_time: '2026-12-22T15:00:00+00:00', end_time: '2026-12-22T23:00:00+00:00', updated_at: '2026-12-12T09:00:00+00:00' });
    const lastApply = { applied_at: APPLIED_AT, slots: [], written: [written(published), written(unpublished)] };
    const plan = planWeek(input({ shifts: [published, unpublished], lastApply }));
    expect(plan.operations.delete.sort()).toEqual([published.id, unpublished.id].sort());
    expect(plan.flags.edited_after_apply).toEqual([]);
  });

  it('flags a shift that has no entry in the written list of the last apply', () => {
    const handMade = shift({ employee_id: E2, updated_at: '2026-12-01T00:00:00+00:00' });
    const plan = planWeek(input({ shifts: [handMade], lastApply: { applied_at: APPLIED_AT, slots: [], written: [] } }));
    expect(plan.flags.edited_after_apply.map((f) => f.shift_id)).toEqual([handMade.id]);
  });

  it('compares the timestamps as instants, and null with IS DISTINCT FROM semantics', () => {
    const a = shift({ employee_id: E2 });
    const b = shift({ employee_id: E2, start_time: '2026-12-22T15:00:00+00:00', end_time: '2026-12-22T23:00:00+00:00' });
    const c = shift({ employee_id: E2, start_time: '2026-12-23T15:00:00+00:00', end_time: '2026-12-23T23:00:00+00:00', break_duration: null });
    const lastApply = {
      applied_at: APPLIED_AT,
      slots: [],
      written: [
        // The same instants in another offset format: no flag.
        written(a, { start_time: '2026-12-21T09:00:00-06:00', end_time: '2026-12-21T17:00:00.000000-06:00' }),
        // null notes and '' notes differ.
        written(b, { notes: '' }),
        // null break and 0 break differ.
        written(c, { break_duration: 0 }),
      ],
    };
    const plan = planWeek(input({ template: [], shifts: [a, b, c], lastApply }));
    expect(plan.flags.edited_after_apply.map((f) => f.shift_id).sort()).toEqual([b.id, c.id].sort());
  });

  it('lists the equal live shifts that the apply keeps', () => {
    const equal = shift();
    const extra = shift({ employee_id: E2 });
    const plan = planWeek(input({ shifts: [equal, extra] }));
    expect(plan.operations.keep).toEqual([equal.id]);
    const fill = planWeek(input({ mode: 'fill_gaps', shifts: [equal, extra] }));
    expect(fill.operations.keep).toEqual([equal.id]);
  });

  it('flags a deleted day that the last apply wrote', () => {
    const plan = planWeek(input({ lastApply: { applied_at: APPLIED_AT, slots: [`${E1}:${MONDAY}`], written: [] } }));
    expect(plan.flags.deleted_day).toEqual([expect.objectContaining({ employee_id: E1, day: MONDAY })]);
    const plan2 = planWeek(input());
    expect(plan2.flags.deleted_day).toEqual([]);
    expect(plan2.flags.edited_after_apply).toEqual([]);
  });

  it('lists the employees of published shifts that the apply deletes or changes (TLA+ NotifySkipChanges)', () => {
    const changed = shift({ position: 'Cook', is_published: true });
    const deleted = shift({ employee_id: E2, is_published: true });
    const draft = shift({ employee_id: E2, start_time: '2026-12-22T15:00:00+00:00', end_time: '2026-12-22T23:00:00+00:00' });
    const plan = planWeek(input({ shifts: [changed, deleted, draft] }));
    expect(plan.notify).toEqual([
      { employee_id: E1, employee_name: 'Ana' },
      { employee_id: E2, employee_name: 'Ben' },
    ]);
    const insertOnly = planWeek(input());
    expect(insertOnly.notify).toEqual([]);
  });

  it('gives the raw updated_at strings of the whole read range (TLA+ NoToken stale state)', () => {
    const cancelled = shift({ status: 'cancelled', updated_at: '2026-12-01T10:00:00.999999+00:00' });
    const plan = planWeek(input({ shifts: [cancelled] }));
    expect(plan.expected.shifts).toEqual([{ id: cancelled.id, updated_at: '2026-12-01T10:00:00.999999+00:00' }]);
    expect(plan.expected.employees).toEqual([{ id: E1, is_active: true }]);
  });

  it('throws on an invalid template time', () => {
    expect(() => planWeek(input({ template: [snap({ end_time: 'x' })] }))).toThrow('invalid shift time');
  });

  it('flags a lost shift on a day where a template employee has time off, whoever works it', () => {
    // Ana (template) is off Monday. Ben covers Monday, and replace deletes Ben's shift.
    const off = { id: 't1', employee_id: E1, start_date: '2026-12-21', end_date: '2026-12-21', updated_at: '2026-12-02T00:00:00.5+00:00' };
    const cover = shift({ employee_id: E2 });
    const plan = planWeek(input({ shifts: [cover], timeOffs: [off] }));
    expect(plan.operations.delete).toEqual([cover.id]);
    expect(plan.flags.time_off_cover).toEqual([expect.objectContaining({ shift_id: cover.id })]);
  });

  it('does not throw on a malformed written entry of the last apply', () => {
    const s = shift({ position: 'Cook' });
    const written = [null, 'x', { id: s.id, start_time: MON_START, end_time: MON_END, break_duration: 30, position: 'Cook', notes: null }] as unknown as WrittenEntry[];
    const plan = planWeek(input({ shifts: [s], lastApply: { applied_at: APPLIED_AT, slots: [], written } }));
    expect(plan.operations.change).toHaveLength(1);
    expect(plan.flags.edited_after_apply).toEqual([]);
  });

  it('plans a null template break as 0, so a second replace is empty', () => {
    const legacy = snap({ break_duration: null as unknown as number });
    const first = planWeek(input({ template: [legacy] }));
    expect(first.operations.insert[0].break_duration).toBe(0);
    const week = applyPlan([], first);
    const second = planWeek(input({ template: [legacy], shifts: week }));
    expect(opCount(second)).toBe(0);
  });

  it('does not throw on a legacy shift with null stamps, and does not flag it', () => {
    const legacy = shift({ created_at: null, updated_at: null, position: 'Cook' });
    const plan = planWeek(input({ shifts: [legacy], lastApply: { applied_at: APPLIED_AT, slots: [], written: [written(legacy)] } }));
    expect(plan.operations.change.map((c) => c.id)).toEqual([legacy.id]);
    expect(plan.flags.edited_after_apply).toEqual([]);
  });
});

describe('planWeek idempotency', () => {
  // A small deterministic generator (LCG) of weeks.
  function rng(seed: number) {
    let x = seed;
    return () => {
      x = (x * 1103515245 + 12345) % 2147483648;
      return x / 2147483648;
    };
  }

  it('gives an empty plan on the second apply of a generated week', () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const r = rng(seed);
      const emps = [E1, E2];
      const template: TemplateSnapshot[] = [];
      const n = Math.floor(r() * 6);
      for (let i = 0; i < n; i += 1) {
        const h = 6 + Math.floor(r() * 12);
        template.push(snap({
          day_offset: Math.floor(r() * 7),
          employee_id: emps[Math.floor(r() * 2)],
          start_time: `${String(h).padStart(2, '0')}:00`,
          end_time: `${String(h + 1 + Math.floor(r() * 5)).padStart(2, '0')}:00`,
          notes: r() < 0.5 ? null : '',
        }));
      }
      const shifts: PlanShift[] = [];
      const m = Math.floor(r() * 6);
      for (let i = 0; i < m; i += 1) {
        const day = Math.floor(r() * 7);
        const startMs = Date.parse('2026-12-21T12:00:00Z') + day * 86_400_000 + Math.floor(r() * 10) * 3_600_000;
        shifts.push(shift({
          employee_id: emps[Math.floor(r() * 2)],
          start_time: new Date(startMs).toISOString(),
          end_time: new Date(startMs + 4 * 3_600_000).toISOString(),
          status: r() < 0.2 ? 'cancelled' : 'scheduled',
          locked: r() < 0.2,
        }));
      }
      const timeOffs = r() < 0.3 ? [{ id: 't1', employee_id: E1, start_date: '2026-12-23', end_date: '2026-12-23', updated_at: APPLIED_AT }] : [];
      for (const mode of ['replace', 'fill_gaps'] as const) {
        const first = planWeek(input({ mode, template, shifts, timeOffs }));
        const after = applyPlan(shifts, first);
        const second = planWeek(input({ mode, template, shifts: after, timeOffs }));
        expect({ seed, mode, ops: second.operations }).toEqual({
          seed,
          mode,
          ops: expect.objectContaining({ delete: [], change: [], insert: [] }),
        });
      }
    }
  });
});

describe('weekTemplatePlan import list', () => {
  it('imports no MCP file, no registry, no Deno and no URL module', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/_shared/weekTemplatePlan.ts'), 'utf8');
    const fromSpecifiers = [...src.matchAll(/(?:import|export)[^'"]*?from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    // A side-effect import has no from clause: import './x.ts';
    const bareSpecifiers = [...src.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    const specifiers = [...fromSpecifiers, ...bareSpecifiers];
    expect(specifiers.length).toBeGreaterThan(0);
    for (const spec of specifiers) {
      expect(spec).not.toMatch(/(^|\/)mcp[^/]*\.ts$/);
      expect(spec).not.toMatch(/tools-registry/);
      expect(spec).not.toMatch(/^(npm:|jsr:|https?:)/);
    }
    expect(src).not.toMatch(/\bDeno\./);
    expect(src).not.toMatch(/import\(/);
  });
});
