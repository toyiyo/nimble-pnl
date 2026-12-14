import { describe, it, expect } from 'vitest';

import {
  buildShiftsFromTemplate,
  runWeekTemplateTool,
  templateWeekBounds,
} from '../../supabase/functions/_shared/mcpWeekTemplateTools';
import { TEMPLATE_MAX_ENTRIES } from '../../supabase/functions/_shared/mcpWebToolLimits';
import type { WebToolContext } from '../../supabase/functions/_shared/mcpWriteFlow';
import { makeFakeSupabase, type FakeOptions, type Row } from './helpers/fakeMcpSupabase';

const RID = '11111111-1111-4111-8111-111111111111';
const T1 = '22222222-2222-4222-8222-222222222222';
const E1 = 'e1000000-0000-4000-8000-000000000001';
const E2 = 'e2000000-0000-4000-8000-000000000002';
const E3 = 'e3000000-0000-4000-8000-000000000003';
const E4 = 'e4000000-0000-4000-8000-000000000004';
const TZ = 'America/Chicago';
// Sunday 2026-12-06, 12:00 in Chicago.
const NOW = new Date('2026-12-06T18:00:00Z');
const STAMP = '2026-12-01 10:00:00.123456+00';

const SNAPS = [
  { day_offset: 0, start_time: '09:00:00', end_time: '17:00:00', break_duration: 30, position: 'Server', employee_id: E1, employee_name: 'Ann', notes: null },
  { day_offset: 4, start_time: '22:00:00', end_time: '02:00:00', break_duration: 0, position: 'Cook', employee_id: E2, employee_name: 'Bob', notes: 'close' },
  { day_offset: 2, start_time: '10:00:00', end_time: '14:00:00', break_duration: 0, position: 'Host', employee_id: E3, employee_name: 'Cal', notes: null },
];

const EMPLOYEES: Row[] = [
  { id: E1, restaurant_id: RID, name: 'Ann', is_active: true, date_of_birth: null, is_minor: false },
  { id: E2, restaurant_id: RID, name: 'Bob', is_active: true, date_of_birth: null, is_minor: false },
  { id: E3, restaurant_id: RID, name: 'Cal', is_active: false, date_of_birth: null, is_minor: false },
  { id: E4, restaurant_id: RID, name: 'Dee', is_active: true, date_of_birth: null, is_minor: false },
];

const shift = (id: string, employee_id: string, start: string, end: string, extra: Row = {}): Row => ({
  id, restaurant_id: RID, employee_id, start_time: start, end_time: end, break_duration: 0,
  status: 'scheduled', locked: false, position: 'Server', updated_at: '2026-12-01T00:00:00+00:00', ...extra,
});

function setup(extra: Partial<FakeOptions> = {}, shifts: Row[] = []) {
  return makeFakeSupabase({
    caps: { 'view:scheduling': true, 'edit:scheduling': true },
    ...extra,
    tables: {
      schedule_plan_templates: [
        { id: T1, restaurant_id: RID, name: 'Stable Winter', shifts: SNAPS, shift_count: 3, created_at: '2026-11-01T00:00:00Z', updated_at: STAMP },
      ],
      employees_secure: EMPLOYEES,
      shifts,
      ...extra.tables,
    },
  });
}

function ctxOf(supabase: unknown): WebToolContext {
  return { supabase, restaurantId: RID, tz: TZ, now: NOW, userRole: 'manager', userId: 'user-1' };
}

async function call(fake: ReturnType<typeof setup>, name: string, args: Row) {
  return runWeekTemplateTool(name, args, ctxOf(fake.supabase));
}

/** Preview, then confirm with the token and the same args. */
async function previewThenConfirm(fake: ReturnType<typeof setup>, name: string, args: Row, between?: () => void) {
  const preview = await call(fake, name, { ...args, preview: true });
  if (!preview.ok) throw new Error(JSON.stringify(preview.error));
  between?.();
  const confirm = await call(fake, name, { ...args, confirmed: true, preview_token: preview.data.preview_token });
  return { preview, confirm };
}

describe('week template time helpers', () => {
  it('builds the instants in the restaurant zone, with an overnight end on the next day', () => {
    const out = buildShiftsFromTemplate(SNAPS, '2026-12-07', TZ);
    expect(out.map((s) => [s.employee_id, s.start_time, s.end_time])).toEqual([
      [E1, '2026-12-07T15:00:00.000Z', '2026-12-07T23:00:00.000Z'],
      [E2, '2026-12-12T04:00:00.000Z', '2026-12-12T08:00:00.000Z'],
      [E3, '2026-12-09T16:00:00.000Z', '2026-12-09T20:00:00.000Z'],
    ]);
  });

  it('skips a day_offset outside 0..6', () => {
    expect(buildShiftsFromTemplate([{ ...SNAPS[0], day_offset: 7 }], '2026-12-07', TZ)).toEqual([]);
  });

  it('gives the week bounds from Monday 00:00 to the last ms before the next Monday, in the zone', () => {
    expect(templateWeekBounds('2026-12-07', TZ)).toEqual({
      start: '2026-12-07T06:00:00.000Z',
      end: '2026-12-14T05:59:59.999Z',
    });
  });
});

describe('list_week_templates and get_week_template', () => {
  it('lists the templates with the zone', async () => {
    const res = await call(setup(), 'list_week_templates', {});
    expect(res).toEqual({
      ok: true,
      data: {
        tz: TZ,
        templates: [{ id: T1, name: 'Stable Winter', entry_count: 3, created_at: '2026-11-01T00:00:00Z', updated_at: STAMP }],
      },
    });
  });

  it('gives the entries with the index, the local times, and the employee state', async () => {
    const res = await call(setup(), 'get_week_template', { template_id: T1 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.tz).toBe(TZ);
    expect(res.data.entries).toEqual([
      { index: 0, day: 'mon', start: '09:00', end: '17:00', overnight: false, break_minutes: 30, position: 'Server', employee_id: E1, employee_name: 'Ann', employee_active: true, notes: null },
      { index: 1, day: 'fri', start: '22:00', end: '02:00', overnight: true, break_minutes: 0, position: 'Cook', employee_id: E2, employee_name: 'Bob', employee_active: true, notes: 'close' },
      { index: 2, day: 'wed', start: '10:00', end: '14:00', overnight: false, break_minutes: 0, position: 'Host', employee_id: E3, employee_name: 'Cal', employee_active: false, notes: null },
    ]);
  });

  it('marks overnight by the clock value, the same as the apply, for mixed HH:MM and HH:MM:SS', async () => {
    const snaps = [
      { ...SNAPS[0], start_time: '10:00', end_time: '10:00:00' },
      { ...SNAPS[0], start_time: '09:00:00', end_time: '17:00' },
    ];
    const fake = setup({
      tables: {
        schedule_plan_templates: [{ id: T1, restaurant_id: RID, name: 'Mixed', shifts: snaps, shift_count: 2, created_at: '2026-11-01T00:00:00Z', updated_at: STAMP }],
      },
    });
    const res = await call(fake, 'get_week_template', { template_id: T1 });
    if (!res.ok) throw new Error('read failed');
    const built = buildShiftsFromTemplate(snaps, '2026-12-07', TZ);
    const nextDay = built.map((b) => b.end_time.slice(0, 10) !== b.start_time.slice(0, 10) || Date.parse(b.end_time) - Date.parse(b.start_time) >= 86_400_000);
    expect((res.data.entries as Row[]).map((e) => e.overnight)).toEqual(nextDay);
    expect((res.data.entries as Row[]).map((e) => e.overnight)).toEqual([true, false]);
  });

  it('gives NOT_FOUND for a template of another restaurant', async () => {
    const res = await call(setup(), 'get_week_template', { template_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
    expect(res).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });

  it('gives INVALID_ARGUMENTS for an id that is not a UUID', async () => {
    const res = await call(setup(), 'get_week_template', { template_id: 'x' });
    expect(res).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } });
  });
});

describe('update_week_template', () => {
  const ARGS = {
    template_id: T1,
    name: 'Winter v2',
    add: [{ employee_id: E4, day: 'sat', start: '11:00', end: '19:00', position: 'Server' }],
    update: [{ index: 0, employee_id: E2, start: '08:00' }],
    remove: [2],
  };

  it('previews every change and writes nothing', async () => {
    const fake = setup();
    const res = await call(fake, 'update_week_template', { ...ARGS, preview: true });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data).toMatchObject({
      preview: true,
      tz: TZ,
      name: { before: 'Stable Winter', after: 'Winter v2' },
      entry_count: { before: 3, after: 3 },
    });
    const changes = res.data.changes as Record<string, Row[]>;
    expect(changes.added).toEqual([expect.objectContaining({ day: 'sat', start: '11:00', end: '19:00', employee_name: 'Dee' })]);
    expect(changes.updated).toEqual([
      {
        index: 0,
        before: expect.objectContaining({ employee_name: 'Ann', start: '09:00' }),
        after: expect.objectContaining({ employee_id: E2, employee_name: 'Bob', start: '08:00', end: '17:00' }),
      },
    ]);
    expect(changes.removed).toEqual([expect.objectContaining({ index: 2, employee_name: 'Cal' })]);
    expect(fake.recorded.rpcs.filter((r) => r.name === 'update_schedule_plan_template')).toEqual([]);
  });

  it('writes the whole new list in one RPC call with the token stamp', async () => {
    const fake = setup({ rpc: { update_schedule_plan_template: () => ({ data: { id: T1, updated_at: 'new' }, error: null }) } });
    const { confirm } = await previewThenConfirm(fake, 'update_week_template', ARGS);
    expect(confirm).toMatchObject({ ok: true, data: { changed: true, template_id: T1, entry_count: 3 } });
    const calls = fake.recorded.rpcs.filter((r) => r.name === 'update_schedule_plan_template');
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual({
      p_restaurant_id: RID,
      p_template_id: T1,
      p_name: 'Winter v2',
      p_expected_updated_at: STAMP,
      p_shifts: [
        { ...SNAPS[0], employee_id: E2, employee_name: 'Bob', start_time: '08:00:00' },
        SNAPS[1],
        { day_offset: 5, start_time: '11:00:00', end_time: '19:00:00', break_duration: 0, position: 'Server', employee_id: E4, employee_name: 'Dee', notes: null },
      ],
    });
  });

  it.each([
    [{ update: [{ index: 3, start: '08:00' }] }, 'INVALID_ARGUMENTS'],
    [{ update: [{ index: 1, start: '08:00' }], remove: [1] }, 'INVALID_ARGUMENTS'],
    [{ remove: [0, 1, 2] }, 'INVALID_ARGUMENTS'],
    [{}, 'INVALID_ARGUMENTS'],
    [{ add: [{ employee_id: E1, day: 'xyz', start: '09:00', end: '10:00', position: 'S' }] }, 'INVALID_ARGUMENTS'],
    [{ add: [{ employee_id: E1, day: 'mon', start: '9am', end: '10:00', position: 'S' }] }, 'INVALID_ARGUMENTS'],
    [{ add: [{ employee_id: E1, day: 'mon', start: '09:00', end: '09:00', position: 'S' }] }, 'INVALID_ARGUMENTS'],
    [{ update: [{ index: 0, employee_id: E3 }] }, 'EMPLOYEE_NOT_FOUND'],
    [{ update: [{ index: -1, start: '08:00' }] }, 'INVALID_ARGUMENTS'],
    [{ update: [{ index: 0, break_minutes: -5 }] }, 'INVALID_ARGUMENTS'],
    [{ add: [{ employee_id: E1, day: 'mon', start: '09:00', end: '10:00', position: 'S', break_minutes: -1 }] }, 'INVALID_ARGUMENTS'],
    [{ update: null }, 'INVALID_ARGUMENTS'],
    [{ add: null }, 'INVALID_ARGUMENTS'],
    [{ remove: null }, 'INVALID_ARGUMENTS'],
  ])('refuses %j with %s', async (change, code) => {
    const res = await call(setup(), 'update_week_template', { template_id: T1, ...change, preview: true });
    expect(res).toMatchObject({ ok: false, error: { code } });
  });

  it('accepts a break of 0 minutes', async () => {
    const res = await call(setup(), 'update_week_template', { template_id: T1, update: [{ index: 0, break_minutes: 0 }], preview: true });
    expect(res.ok).toBe(true);
  });

  it('gives STALE_PREVIEW and no write when the template changed after the preview', async () => {
    const fake = setup();
    const { confirm } = await previewThenConfirm(fake, 'update_week_template', ARGS, () => {
      fake.tables.schedule_plan_templates[0].updated_at = '2026-12-06 17:00:00+00';
    });
    expect(confirm).toMatchObject({ ok: false, error: { code: 'STALE_PREVIEW' } });
    expect(fake.recorded.rpcs.some((r) => r.name === 'update_schedule_plan_template')).toBe(false);
  });

  it('maps the compare-and-set error of the RPC to STALE_PREVIEW', async () => {
    const fake = setup({
      rpc: {
        update_schedule_plan_template: () => ({
          data: null,
          error: { code: 'P0001', message: 'Template was changed by another user. Reload and try again.' },
        }),
      },
    });
    const { confirm } = await previewThenConfirm(fake, 'update_week_template', ARGS);
    expect(confirm).toMatchObject({ ok: false, error: { code: 'STALE_PREVIEW' } });
  });

  it('gives STALE_PREVIEW, not INVALID_ARGUMENTS, when the edited entry is gone after the preview', async () => {
    const fake = setup();
    const { confirm } = await previewThenConfirm(fake, 'update_week_template', { template_id: T1, update: [{ index: 2, start: '11:00' }] }, () => {
      const row = fake.tables.schedule_plan_templates[0];
      row.shifts = SNAPS.slice(0, 2);
      row.updated_at = '2026-12-02 10:00:00+00';
    });
    expect(confirm).toMatchObject({ ok: false, error: { code: 'STALE_PREVIEW' } });
    expect(fake.recorded.rpcs.some((r) => r.name === 'update_schedule_plan_template')).toBe(false);
  });

  it('refuses an edit that gives more entries than the limit', async () => {
    const full = Array.from({ length: TEMPLATE_MAX_ENTRIES }, (_, i) => ({ ...SNAPS[0], day_offset: i % 7 }));
    const fake = setup({
      tables: {
        schedule_plan_templates: [{ id: T1, restaurant_id: RID, name: 'Full', shifts: full, shift_count: full.length, created_at: '2026-11-01T00:00:00Z', updated_at: STAMP }],
      },
    });
    const res = await call(fake, 'update_week_template', {
      template_id: T1, add: [{ employee_id: E4, day: 'sat', start: '11:00', end: '19:00', position: 'Server' }], preview: true,
    });
    expect(res).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } });
  });

  it('gives PREVIEW_MISMATCH when the confirm args differ', async () => {
    const fake = setup();
    const preview = await call(fake, 'update_week_template', { ...ARGS, preview: true });
    if (!preview.ok) throw new Error('preview failed');
    const res = await call(fake, 'update_week_template', {
      ...ARGS, name: 'Other', confirmed: true, preview_token: preview.data.preview_token,
    });
    expect(res).toMatchObject({ ok: false, error: { code: 'PREVIEW_MISMATCH' } });
  });

  it('gives PREVIEW_REQUIRED for a confirm with no token', async () => {
    const res = await call(setup(), 'update_week_template', { ...ARGS, confirmed: true });
    expect(res).toMatchObject({ ok: false, error: { code: 'PREVIEW_REQUIRED' } });
  });
});

describe('apply_week_template', () => {
  // The target week is Monday 2026-12-07 to Sunday 2026-12-13 in Chicago.
  const WEEK_SHIFTS = [
    shift('s1', E1, '2026-12-08T15:00:00Z', '2026-12-08T23:00:00Z'),
    shift('s2', E1, '2026-12-07T18:00:00Z', '2026-12-08T02:00:00Z', { locked: true }),
    shift('s3', E4, '2026-12-06T15:00:00Z', '2026-12-06T23:00:00Z'),
  ];

  it('previews the creates, the deletes, the skips, and the conflicts in replace mode', async () => {
    const fake = setup({
      rpc: {
        check_timeoff_conflict: (a) => ({
          data: a.p_employee_id === E2 ? [{ time_off_id: 'to1', status: 'approved', start_date: '2026-12-11', end_date: '2026-12-12' }] : [],
          error: null,
        }),
        check_availability_conflict: () => ({ data: [], error: null }),
      },
    }, WEEK_SHIFTS);
    const res = await call(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-09', preview: true });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data).toMatchObject({ preview: true, tz: TZ, week: { start: '2026-12-07', end: '2026-12-13' }, mode: 'replace' });
    expect(res.data.create).toEqual([
      expect.objectContaining({ employee_id: E1, employee_name: 'Ann', start: { utc: '2026-12-07T15:00:00.000Z', local: 'Mon Dec 7, 9:00 AM' } }),
      expect.objectContaining({ employee_id: E2, start: { utc: '2026-12-12T04:00:00.000Z', local: 'Fri Dec 11, 10:00 PM' } }),
    ]);
    expect(res.data.skipped).toEqual([expect.objectContaining({ index: 2, reason: 'employee_inactive' })]);
    expect(res.data.delete).toEqual([expect.objectContaining({ shift_id: 's1' })]);
    expect(res.data.kept_locked).toEqual([expect.objectContaining({ shift_id: 's2' })]);
    const types = (res.data.conflicts as Row[]).map((c) => [c.type, c.employee_id]);
    expect(types).toContainEqual(['overlap', E1]);
    expect(types).toContainEqual(['time_off', E2]);
    expect(fake.recorded.rpcs.some((r) => r.name === 'apply_schedule_plan_template')).toBe(false);
    expect(fake.recorded.rpcs.some((r) => r.name === 'mcp_apply_week_template')).toBe(false);
  });

  it('skips an entry that overlaps a shift of the same employee in merge mode', async () => {
    const fake = setup({}, WEEK_SHIFTS);
    const res = await call(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-07', mode: 'merge', preview: true });
    if (!res.ok) throw new Error('preview failed');
    expect(res.data.skipped).toEqual([
      expect.objectContaining({ index: 0, reason: 'overlaps_existing_shift' }),
      expect.objectContaining({ index: 2, reason: 'employee_inactive' }),
    ]);
    expect(res.data.delete).toEqual([]);
  });

  it('sees a shift of more than one day that starts before the read range and overlaps an entry', async () => {
    // The read range starts on Sunday 2026-12-06 00:00 Chicago (1 day before
    // the week). 'long' starts 2 days before that and ends on Monday, so it
    // overlaps entry 0 of E1. 'old' ends before the range.
    const LONG = [
      shift('long', E1, '2026-12-04T15:00:00Z', '2026-12-07T20:00:00Z'),
      shift('old', E1, '2026-12-01T15:00:00Z', '2026-12-01T23:00:00Z'),
    ];
    const fake = setup({
      rpc: { mcp_apply_week_template: () => ({ data: { inserted_count: 1, skipped_count: 1, deleted_count: 0 }, error: null }) },
    }, LONG);
    const res = await call(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-07', mode: 'merge', preview: true });
    if (!res.ok) throw new Error('preview failed');
    expect(res.data.skipped).toContainEqual(expect.objectContaining({ index: 0, reason: 'overlaps_existing_shift' }));

    const { confirm } = await previewThenConfirm(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-07', mode: 'merge' });
    expect(confirm.ok).toBe(true);
    const rpc = fake.recorded.rpcs.find((r) => r.name === 'mcp_apply_week_template');
    // The RPC compares the same set, so the long shift is in it.
    expect((rpc?.args.p_expected_shifts as Row[]).map((e) => e.id)).toEqual(['long']);
  });

  it('refuses a past week', async () => {
    const res = await call(setup(), 'apply_week_template', { template_id: T1, week_start: '2026-11-23', preview: true });
    expect(res).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } });
  });

  it('refuses a bad mode', async () => {
    const res = await call(setup(), 'apply_week_template', { template_id: T1, week_start: '2026-12-07', mode: 'add', preview: true });
    expect(res).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } });
  });

  it('calls mcp_apply_week_template with the shifts, the week bounds, and the state of the preview', async () => {
    // The RPC gets no inactive entry, so it counts 0 skips. The tool adds the
    // inactive entry (E3), so the result shows 1 skip.
    const fake = setup({
      rpc: { mcp_apply_week_template: () => ({ data: { inserted_count: 2, skipped_count: 0, deleted_count: 1 }, error: null }) },
    }, WEEK_SHIFTS);
    const { confirm } = await previewThenConfirm(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-07' });
    expect(confirm).toMatchObject({ ok: true, data: { changed: true, inserted_count: 2, skipped_count: 1, deleted_count: 1, tz: TZ } });
    expect(fake.recorded.rpcs.some((r) => r.name === 'apply_schedule_plan_template')).toBe(false);
    const applyCalls = fake.recorded.rpcs.filter((r) => r.name === 'mcp_apply_week_template');
    expect(applyCalls).toHaveLength(1);
    const call1 = applyCalls[0];
    expect(call1?.args).toEqual({
      p_restaurant_id: RID,
      p_template_id: T1,
      p_expected_template_updated_at: STAMP,
      p_target_start: '2026-12-07T06:00:00.000Z',
      p_target_end: '2026-12-14T05:59:59.999Z',
      p_merge_mode: 'replace',
      // Only the entries of the employees that were active at the preview.
      p_shifts: buildShiftsFromTemplate(SNAPS, '2026-12-07', TZ)
        .filter((b) => b.employee_id !== E3)
        .map(({ employee_id, start_time, end_time, break_duration, position, notes }) =>
          ({ employee_id, start_time, end_time, break_duration, position, notes })),
      p_expected_shifts: ['s1', 's2', 's3'].map((id) => ({ id, updated_at: '2026-12-01T00:00:00+00:00' })),
    });
  });

  it('adds the inactive entries that the confirm does not send to the skipped_count of the RPC', async () => {
    // The RPC gets only the active entries, so it counts no inactive skip.
    // The preview showed one inactive skip (E3), so the confirm reports it too.
    const fake = setup({
      rpc: { mcp_apply_week_template: () => ({ data: { inserted_count: 2, skipped_count: 0, deleted_count: 1 }, error: null }) },
    }, WEEK_SHIFTS);
    const { confirm } = await previewThenConfirm(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-07' });
    expect(confirm).toMatchObject({ ok: true, data: { inserted_count: 2, skipped_count: 1, deleted_count: 1 } });
  });

  it('keeps the overlap skips of the RPC in merge mode and adds the inactive entries', async () => {
    const fake = setup({
      rpc: { mcp_apply_week_template: () => ({ data: { inserted_count: 1, skipped_count: 1, deleted_count: 0 }, error: null }) },
    }, WEEK_SHIFTS);
    const { confirm } = await previewThenConfirm(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-07', mode: 'merge' });
    expect(confirm).toMatchObject({ ok: true, data: { inserted_count: 1, skipped_count: 2, deleted_count: 0 } });
  });

  it('says that nothing changed when a merge writes no row', async () => {
    const fake = setup({
      rpc: { mcp_apply_week_template: () => ({ data: { inserted_count: 0, skipped_count: 2, deleted_count: 0 }, error: null }) },
    }, WEEK_SHIFTS);
    const { confirm } = await previewThenConfirm(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-07', mode: 'merge' });
    expect(confirm).toMatchObject({
      ok: true,
      data: { changed: false, inserted_count: 0, deleted_count: 0, message: 'No shift was added or deleted. Nothing changed. skipped_count gives the skipped entries.' },
    });
  });

  it('says that nothing changed when each employee of the template is inactive', async () => {
    const fake = setup({
      tables: { employees_secure: EMPLOYEES.map((e) => ({ ...e, is_active: false })) },
      rpc: { mcp_apply_week_template: () => ({ data: { inserted_count: 0, skipped_count: 0, deleted_count: 0 }, error: null }) },
    }, WEEK_SHIFTS);
    const { confirm } = await previewThenConfirm(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-07', mode: 'merge' });
    expect(confirm).toMatchObject({
      ok: true,
      data: { changed: false, inserted_count: 0, skipped_count: 3, message: 'No shift was added or deleted. Nothing changed. skipped_count gives the skipped entries.' },
    });
  });

  it('keeps changed true when a merge adds a shift', async () => {
    const fake = setup({
      rpc: { mcp_apply_week_template: () => ({ data: { inserted_count: 1, skipped_count: 1, deleted_count: 0 }, error: null }) },
    }, WEEK_SHIFTS);
    const { confirm } = await previewThenConfirm(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-07', mode: 'merge' });
    expect(confirm).toMatchObject({ ok: true, data: { changed: true } });
    expect((confirm as { data: Record<string, unknown> }).data.message).toBeUndefined();
  });

  it('maps the PT409 of mcp_apply_week_template to STALE_PREVIEW', async () => {
    const fake = setup({
      rpc: { mcp_apply_week_template: () => ({ data: null, error: { code: 'PT409', message: 'The shifts of the week changed after the preview.' } }) },
    }, WEEK_SHIFTS);
    const { confirm } = await previewThenConfirm(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-07' });
    expect(confirm).toMatchObject({ ok: false, error: { code: 'STALE_PREVIEW' } });
  });

  it.each(['40P01', '55P03'])('maps the lock error %s of mcp_apply_week_template to CONFLICT_RETRY', async (sqlstate) => {
    const fake = setup({
      rpc: { mcp_apply_week_template: () => ({ data: null, error: { code: sqlstate, message: 'canceling statement due to lock timeout' } }) },
    }, WEEK_SHIFTS);
    const { confirm } = await previewThenConfirm(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-07' });
    expect(confirm).toMatchObject({ ok: false, error: { code: 'CONFLICT_RETRY' } });
  });

  it('refuses a template with more entries than the limit, with no conflict RPC', async () => {
    const big = Array.from({ length: TEMPLATE_MAX_ENTRIES + 1 }, (_, i) => ({ ...SNAPS[0], day_offset: i % 7 }));
    const fake = setup({
      tables: {
        schedule_plan_templates: [{ id: T1, restaurant_id: RID, name: 'Big', shifts: big, shift_count: big.length, created_at: '2026-11-01T00:00:00Z', updated_at: STAMP }],
      },
    });
    const res = await call(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-07', preview: true });
    expect(res).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } });
    expect(fake.recorded.rpcs.filter((r) => r.name !== 'user_has_capability')).toEqual([]);
  });

  it('gives STALE_PREVIEW and no write when an employee of the template becomes inactive after the preview', async () => {
    const fake = setup({
      rpc: { mcp_apply_week_template: () => ({ data: { inserted_count: 1, skipped_count: 2, deleted_count: 1 }, error: null }) },
    }, WEEK_SHIFTS);
    const { confirm } = await previewThenConfirm(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-07' }, () => {
      const bob = fake.tables.employees_secure.find((e) => e.id === E2)!;
      bob.is_active = false;
    });
    expect(confirm).toMatchObject({ ok: false, error: { code: 'STALE_PREVIEW' } });
    expect(fake.recorded.rpcs.some((r) => r.name === 'mcp_apply_week_template')).toBe(false);
  });

  it('gives STALE_PREVIEW when a shift of the week changed after the preview', async () => {
    const fake = setup({}, WEEK_SHIFTS);
    const { confirm } = await previewThenConfirm(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-07' }, () => {
      fake.tables.shifts.push(shift('s9', E4, '2026-12-10T15:00:00Z', '2026-12-10T20:00:00Z'));
    });
    expect(confirm).toMatchObject({ ok: false, error: { code: 'STALE_PREVIEW' } });
    expect(fake.recorded.rpcs.some((r) => r.name === 'mcp_apply_week_template')).toBe(false);
  });
});

describe('week templates of another restaurant', () => {
  const RID_B = '99999999-9999-4999-8999-999999999999';
  const T_B = '33333333-3333-4333-8333-333333333333';
  const E_B = 'eb000000-0000-4000-8000-00000000000b';
  function setupTwo() {
    return setup({
      rpc: { mcp_apply_week_template: () => ({ data: { inserted_count: 2, skipped_count: 1, deleted_count: 1 }, error: null }) },
      tables: {
        schedule_plan_templates: [
          { id: T1, restaurant_id: RID, name: 'Stable Winter', shifts: SNAPS, shift_count: 3, created_at: '2026-11-01T00:00:00Z', updated_at: STAMP },
          { id: T_B, restaurant_id: RID_B, name: 'Other', shifts: SNAPS, shift_count: 3, created_at: '2026-11-02T00:00:00Z', updated_at: STAMP },
        ],
        employees_secure: [...EMPLOYEES, { id: E_B, restaurant_id: RID_B, name: 'Bea', is_active: true, date_of_birth: null, is_minor: false }],
        shifts: [
          shift('s1', E1, '2026-12-08T15:00:00Z', '2026-12-08T23:00:00Z'),
          shift('sb', E_B, '2026-12-08T15:00:00Z', '2026-12-08T23:00:00Z', { restaurant_id: RID_B }),
        ],
      },
    });
  }

  it('does not list the template of another restaurant', async () => {
    const res = await call(setupTwo(), 'list_week_templates', {});
    if (!res.ok) throw new Error('list failed');
    expect((res.data.templates as Row[]).map((t) => t.id)).toEqual([T1]);
  });

  it('gives NOT_FOUND for the real id of a template of another restaurant', async () => {
    const fake = setupTwo();
    expect(await call(fake, 'get_week_template', { template_id: T_B })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await call(fake, 'update_week_template', { template_id: T_B, name: 'x', preview: true }))
      .toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await call(fake, 'apply_week_template', { template_id: T_B, week_start: '2026-12-07', preview: true }))
      .toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });

  it('refuses an employee of another restaurant in a template edit', async () => {
    const res = await call(setupTwo(), 'update_week_template', {
      template_id: T1, add: [{ employee_id: E_B, day: 'sat', start: '11:00', end: '19:00', position: 'Server' }], preview: true,
    });
    expect(res).toMatchObject({ ok: false, error: { code: 'EMPLOYEE_NOT_FOUND' } });
  });

  it('does not delete or expect a shift of another restaurant', async () => {
    const fake = setupTwo();
    const { preview } = await previewThenConfirm(fake, 'apply_week_template', { template_id: T1, week_start: '2026-12-07' });
    if (!preview.ok) throw new Error('preview failed');
    expect((preview.data.delete as Row[]).map((d) => d.shift_id)).toEqual(['s1']);
    const sent = fake.recorded.rpcs.find((r) => r.name === 'mcp_apply_week_template');
    expect((sent?.args.p_expected_shifts as Row[]).map((r) => r.id)).toEqual(['s1']);
  });
});
