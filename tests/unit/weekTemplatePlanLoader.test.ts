/**
 * loadWeekPlanInput: the read side of the week template planner.
 * Design: docs/superpowers/specs/2026-11-28-mcp-week-template-tools-design.md section 3.
 *
 * The week is Monday 2026-12-21 in America/Chicago (UTC-6 in December).
 * Week: [2026-12-21T06:00Z, 2026-12-28T06:00Z). Read range: the week +/- 1 day.
 */
import { describe, expect, it } from 'vitest';

import {
  loadWeekPlanInput,
  WeekPlanLoadError,
  WEEK_PLAN_ID_CHUNK,
} from '../../supabase/functions/_shared/weekTemplatePlan';
import { filterValue, makeLaborStubClient, type QueryRecord, type Row } from './helpers/laborStubClient';

const REST = 'rest-1';
const OTHER = 'rest-2';
const TEMPLATE = 'tpl-1';
const MONDAY = '2026-12-21';
const TZ = 'America/Chicago';
const READ_START = '2026-12-20T06:00:00.000Z';
const READ_END = '2026-12-29T06:00:00.000Z';
// The read start minus 24 hours: the lower bound of start_time.
const READ_FLOOR = '2026-12-19T06:00:00.000Z';
const WRITTEN = [
  { id: 's-in', start_time: '2026-12-21T15:00:00+00:00', end_time: '2026-12-21T23:00:00+00:00', break_duration: 30, position: 'Cook', notes: null },
];

const templateEntry = {
  day_offset: 0,
  start_time: '09:00:00',
  end_time: '17:00:00',
  break_duration: 30,
  position: 'Cook',
  employee_id: 'e1',
  employee_name: 'Alma',
  notes: null,
};

function shift(id: string, start: string, end: string, extra: Row = {}): Row {
  return {
    id,
    restaurant_id: REST,
    employee_id: 'e1',
    start_time: start,
    end_time: end,
    break_duration: 30,
    position: 'Cook',
    notes: null,
    status: 'scheduled',
    locked: false,
    is_published: false,
    created_at: '2026-12-01T10:00:00.123456+00:00',
    updated_at: '2026-12-02T10:00:00.123456+00:00',
    ...extra,
  };
}

function baseTables(): Record<string, Row[]> {
  return {
    schedule_plan_templates: [
      { id: TEMPLATE, restaurant_id: REST, shifts: [templateEntry] },
      { id: 'tpl-x', restaurant_id: OTHER, shifts: [] },
    ],
    shifts: [
      shift('s-in', '2026-12-21T15:00:00.000Z', '2026-12-21T23:00:00.000Z'),
      // Starts the day before the week: in the read range.
      shift('s-before', '2026-12-20T07:00:00.000Z', '2026-12-20T12:00:00.000Z', { status: 'cancelled' }),
      // Overlaps the read start, but starts more than 24 hours before it: not in the read range.
      shift('s-long', '2026-12-18T00:00:00.000Z', '2026-12-20T12:00:00.000Z'),
      // Ends before the read range.
      shift('s-old', '2026-12-19T07:00:00.000Z', '2026-12-19T12:00:00.000Z'),
      // Starts after the read range.
      shift('s-late', '2026-12-29T07:00:00.000Z', '2026-12-29T12:00:00.000Z'),
      shift('s-other', '2026-12-21T15:00:00.000Z', '2026-12-21T23:00:00.000Z', { restaurant_id: OTHER }),
    ],
    time_punches: [
      { id: 'p1', restaurant_id: REST, shift_id: 's-in' },
      { id: 'p2', restaurant_id: REST, shift_id: 's-in' },
      { id: 'p3', restaurant_id: REST, shift_id: 's-old' },
    ],
    shift_trades: [
      { id: 't1', restaurant_id: REST, offered_shift_id: 's-before', status: 'pending_approval' },
      { id: 't2', restaurant_id: REST, offered_shift_id: 's-in', status: 'rejected' },
    ],
    time_off_requests: [
      { id: 'to-1', restaurant_id: REST, employee_id: 'e1', status: 'approved', start_date: '2026-12-27', end_date: '2026-12-30', updated_at: '2026-12-03T00:00:00+00:00' },
      { id: 'to-2', restaurant_id: REST, employee_id: 'e1', status: 'pending', start_date: '2026-12-22', end_date: '2026-12-22', updated_at: '2026-12-03T00:00:00+00:00' },
      { id: 'to-3', restaurant_id: REST, employee_id: 'e1', status: 'approved', start_date: '2026-12-10', end_date: '2026-12-20', updated_at: '2026-12-03T00:00:00+00:00' },
      { id: 'to-4', restaurant_id: OTHER, employee_id: 'e9', status: 'approved', start_date: '2026-12-22', end_date: '2026-12-22', updated_at: '2026-12-03T00:00:00+00:00' },
    ],
    employees: [
      { id: 'e1', restaurant_id: REST, name: 'Alma', is_active: true },
      { id: 'e2', restaurant_id: REST, name: 'Bea', is_active: false },
      { id: 'e9', restaurant_id: OTHER, name: 'Zed', is_active: true },
    ],
    schedule_template_applications: [
      { id: 'a1', restaurant_id: REST, week_start: MONDAY, applied_at: '2026-12-05T00:00:00.000001+00:00', slots: ['e1:2026-12-21'] },
      { id: 'a2', restaurant_id: REST, week_start: MONDAY, applied_at: '2026-12-06T00:00:00.000001+00:00', slots: ['e1:2026-12-22'], written: WRITTEN },
      { id: 'a3', restaurant_id: REST, week_start: '2026-12-28', applied_at: '2026-12-07T00:00:00+00:00', slots: [] },
    ],
  };
}

describe('loadWeekPlanInput', () => {
  it('reads the template, the read range, the pins, the time off, the employees and the last apply', async () => {
    const client = makeLaborStubClient(baseTables());
    const input = await loadWeekPlanInput(client, REST, TEMPLATE, MONDAY, TZ);

    expect(input.monday).toBe(MONDAY);
    expect(input.tz).toBe(TZ);
    expect(input.template).toEqual([templateEntry]);
    expect(input.shifts.map((s) => s.id).sort()).toEqual(['s-before', 's-in']);
    const sIn = input.shifts.find((s) => s.id === 's-in');
    // The stub does not project the select, so compare the PlanShift fields only.
    expect(sIn).toMatchObject({
      id: 's-in',
      employee_id: 'e1',
      start_time: '2026-12-21T15:00:00.000Z',
      end_time: '2026-12-21T23:00:00.000Z',
      break_duration: 30,
      position: 'Cook',
      notes: null,
      status: 'scheduled',
      locked: false,
      is_published: false,
      created_at: '2026-12-01T10:00:00.123456+00:00',
      updated_at: '2026-12-02T10:00:00.123456+00:00',
    });
    expect(input.punchedShiftIds).toEqual(['s-in']);
    expect(input.tradedShiftIds).toEqual(['s-before']);
    expect(input.timeOffs).toMatchObject([
      { id: 'to-1', employee_id: 'e1', start_date: '2026-12-27', end_date: '2026-12-30', updated_at: '2026-12-03T00:00:00+00:00' },
    ]);
    expect(input.employees).toMatchObject([
      { id: 'e1', name: 'Alma', is_active: true },
      { id: 'e2', name: 'Bea', is_active: false },
    ]);
    expect(input.lastApply).toEqual({ applied_at: '2026-12-06T00:00:00.000001+00:00', slots: ['e1:2026-12-22'], written: WRITTEN });
    const [apply] = client.recordsFor('schedule_template_applications');
    expect(String(apply.select).split(',').map((c) => c.trim()).sort()).toEqual(['applied_at', 'slots', 'written']);
  });

  it('reads the shifts that overlap the week +/- 1 day, with keyset paging', async () => {
    const client = makeLaborStubClient(baseTables());
    await loadWeekPlanInput(client, REST, TEMPLATE, MONDAY, TZ);
    const [rec] = client.recordsFor('shifts');
    expect(filterValue(rec, 'eq', 'restaurant_id')).toBe(REST);
    expect(filterValue(rec, 'lte', 'start_time')).toBe(READ_END);
    expect(filterValue(rec, 'gte', 'end_time')).toBe(READ_START);
    expect(filterValue(rec, 'gte', 'start_time')).toBe(READ_FLOOR);
    expect(rec.orders.map(([c]) => c)).toEqual(['start_time', 'id']);
    expect(rec.select).not.toContain('*');
    const columns = String(rec.select).split(',').map((c) => c.trim());
    expect(columns.sort()).toEqual(
      ['id', 'employee_id', 'start_time', 'end_time', 'break_duration', 'position', 'notes', 'status', 'locked', 'is_published', 'created_at', 'updated_at'].sort(),
    );
  });

  it('reads the active trades and the approved time off with the executor filters', async () => {
    const client = makeLaborStubClient(baseTables());
    await loadWeekPlanInput(client, REST, TEMPLATE, MONDAY, TZ);
    const [trade] = client.recordsFor('shift_trades');
    expect(filterValue(trade, 'in', 'status')).toEqual(['open', 'pending_approval']);
    const [timeOff] = client.recordsFor('time_off_requests');
    expect(filterValue(timeOff, 'eq', 'status')).toBe('approved');
    expect(filterValue(timeOff, 'lte', 'start_date')).toBe('2026-12-27');
    expect(filterValue(timeOff, 'gte', 'end_date')).toBe(MONDAY);
  });

  it('gives a null last apply and sends no pin query when the week has no apply and no shifts', async () => {
    const tables = baseTables();
    tables.shifts = [];
    tables.schedule_template_applications = [];
    const client = makeLaborStubClient(tables);
    const input = await loadWeekPlanInput(client, REST, TEMPLATE, MONDAY, TZ);
    expect(input.shifts).toEqual([]);
    expect(input.punchedShiftIds).toEqual([]);
    expect(input.tradedShiftIds).toEqual([]);
    expect(input.lastApply).toBeNull();
    expect(client.recordsFor('time_punches')).toHaveLength(0);
    expect(client.recordsFor('shift_trades')).toHaveLength(0);
  });

  it('splits the pin queries into chunks of shift ids', async () => {
    const tables = baseTables();
    const count = WEEK_PLAN_ID_CHUNK + 5;
    tables.shifts = Array.from({ length: count }, (_, i) =>
      shift(`s-${String(i).padStart(4, '0')}`, '2026-12-22T15:00:00.000Z', '2026-12-22T16:00:00.000Z'),
    );
    tables.time_punches = [{ id: 'p9', restaurant_id: REST, shift_id: `s-${String(count - 1).padStart(4, '0')}` }];
    const client = makeLaborStubClient(tables);
    const input = await loadWeekPlanInput(client, REST, TEMPLATE, MONDAY, TZ);
    expect(input.shifts).toHaveLength(count);
    expect(input.punchedShiftIds).toEqual([`s-${String(count - 1).padStart(4, '0')}`]);
    const punchRecs = client.recordsFor('time_punches');
    expect(punchRecs.length).toBe(2);
    expect((filterValue(punchRecs[0], 'in', 'shift_id') as string[]).length).toBe(WEEK_PLAN_ID_CHUNK);
    expect(client.recordsFor('shift_trades').length).toBe(2);
  });

  it('gives an empty template when the shifts column is not an array', async () => {
    const tables = baseTables();
    tables.schedule_plan_templates = [{ id: TEMPLATE, restaurant_id: REST, shifts: null }];
    const input = await loadWeekPlanInput(makeLaborStubClient(tables), REST, TEMPLATE, MONDAY, TZ);
    expect(input.template).toEqual([]);
  });

  it('throws NOT_FOUND for a template of another restaurant', async () => {
    const client = makeLaborStubClient(baseTables());
    const err = await loadWeekPlanInput(client, REST, 'tpl-x', MONDAY, TZ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WeekPlanLoadError);
    expect((err as WeekPlanLoadError).code).toBe('NOT_FOUND');
  });

  it('throws CAPPED when the shift read hits the page cap', async () => {
    const tables: Record<string, Row[] | ((r: QueryRecord) => Row[])> = baseTables();
    let n = 0;
    tables.shifts = (record: QueryRecord) => {
      const size = (record.range?.[1] ?? 0) + 1;
      return Array.from({ length: size }, () => {
        n += 1;
        return shift(`s-${String(n).padStart(6, '0')}`, '2026-12-22T15:00:00.000Z', '2026-12-22T16:00:00.000Z');
      });
    };
    const err = await loadWeekPlanInput(makeLaborStubClient(tables), REST, TEMPLATE, MONDAY, TZ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WeekPlanLoadError);
    expect((err as WeekPlanLoadError).code).toBe('CAPPED');
  });

  it('throws QUERY when a read fails', async () => {
    const client = makeLaborStubClient(baseTables(), {
      errorFor: (record) => (record.table === 'time_off_requests' ? { message: 'boom' } : null),
    });
    const err = await loadWeekPlanInput(client, REST, TEMPLATE, MONDAY, TZ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WeekPlanLoadError);
    expect((err as WeekPlanLoadError).code).toBe('QUERY');
  });
});
