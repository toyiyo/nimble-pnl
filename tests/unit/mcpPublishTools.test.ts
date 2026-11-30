import { describe, it, expect, vi } from 'vitest';
import {
  runPublishWeek,
  runGetWeekChangeLog,
  runGetPendingNotifications,
  localDateTime,
  scheduleTimeZone,
  changedFieldsEntry,
  type PublishToolDeps,
} from '../../supabase/functions/_shared/mcpPublishTools';

const R = 'rest-1';
const TZ = 'America/Chicago';
const ANA = 'emp-ana';
const BEN = 'emp-ben';
const NOW = new Date('2030-01-03T18:00:00Z'); // Thu Jan 3, 2030, noon in Chicago

type Result = { data: unknown; error: { message: string } | null; count?: number | null };

/** A PostgREST-like builder: every filter returns the builder; await gives the table result. */
function fakeSupabase(tables: Record<string, Result>, rpcs: Record<string, Result | ((args: unknown) => Result)>) {
  const calls: { table: string; filters: unknown[][] }[] = [];
  const rpc = vi.fn(async (name: string, args: unknown) => {
    const r = rpcs[name];
    if (!r) throw new Error(`unexpected rpc ${name}`);
    return typeof r === 'function' ? r(args) : r;
  });
  const from = vi.fn((table: string) => {
    const entry = { table, filters: [] as unknown[][] };
    calls.push(entry);
    const builder: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'gte', 'lte', 'in', 'order', 'limit', 'is']) {
      builder[m] = (...a: unknown[]) => {
        entry.filters.push([m, ...a]);
        return builder;
      };
    }
    builder.then = (resolve: (r: Result) => unknown) => resolve(tables[table] ?? { data: [], error: null });
    return builder;
  });
  return { client: { rpc, from }, rpc, from, calls };
}

const draftShift = (id: string, employeeId: string | null, startUtc: string, endUtc: string) => ({
  id,
  employee_id: employeeId,
  start_time: startUtc,
  end_time: endUtc,
  position: 'Server',
});

const pendingRow = (over: Record<string, unknown>) => ({
  change_log_id: 'c1',
  employee_id: ANA,
  employee_name: 'Ana',
  shift_date: '2030-01-07',
  change_type: 'updated',
  changed_at: '2030-01-03T17:00:00Z',
  changed_by: 'user-1',
  shift_id: 's1',
  shift_before: { employee_id: ANA, start_time: '2030-01-07T16:00:00Z', end_time: '2030-01-08T00:00:00Z', position: 'Server' },
  shift_after: { employee_id: ANA, start_time: '2030-01-07T17:00:00Z', end_time: '2030-01-08T00:00:00Z', position: 'Server' },
  state: 'pending',
  notification_id: null,
  ...over,
});

function deps(fake: ReturnType<typeof fakeSupabase>, over: Partial<PublishToolDeps> = {}): PublishToolDeps {
  return {
    supabase: fake.client,
    tz: TZ,
    now: NOW,
    invokeNotify: vi.fn(async () => ({ status: 200, body: { sent: 0, failed: 0, nothingToSend: true, recipients: [] } })),
    notifyWaitMs: 50,
    ...over,
  };
}

const baseTables = (): Record<string, Result> => ({
  schedule_publications: { data: [{ shift_count: 2 }], error: null },
  shifts: { data: [draftShift('d1', BEN, '2030-01-08T15:00:00Z', '2030-01-08T23:00:00Z'), draftShift('d2', null, '2030-01-09T15:00:00Z', '2030-01-09T23:00:00Z')], error: null },
  employees: { data: [{ id: ANA, name: 'Ana', status: 'active' }, { id: BEN, name: 'Ben', status: 'active' }], error: null },
});

describe('localDateTime', () => {
  it('formats an instant in the restaurant zone', () => {
    expect(localDateTime('2030-01-07T16:00:00Z', TZ)).toBe('2030-01-07 10:00');
  });
  it('returns null for no value', () => {
    expect(localDateTime(null, TZ)).toBeNull();
  });
});

describe('changedFieldsEntry', () => {
  it('lists each field that differs, with local times and the break, notes and status', () => {
    const before = { start_time: '2030-01-07T16:00:00Z', end_time: '2030-01-08T00:00:00Z', break_duration: 30, notes: 'a', status: 'scheduled' };
    const after = { ...before, break_duration: 45, notes: 'b', status: 'cancelled' };
    expect(changedFieldsEntry(before, after, TZ)).toEqual({
      changed_fields: {
        break_duration: { from: 30, to: 45 },
        notes: { from: 'a', to: 'b' },
        status: { from: 'scheduled', to: 'cancelled' },
      },
    });
    expect(changedFieldsEntry(before, { ...before, start_time: '2030-01-07T17:00:00Z' }, TZ)).toEqual({
      changed_fields: { start_time: { from: '2030-01-07 10:00', to: '2030-01-07 11:00' } },
    });
  });

  it('reports a notes change that is past the shown excerpt', () => {
    const head = 'n'.repeat(200);
    const out = changedFieldsEntry({ notes: `${head}A` }, { notes: `${head}B` }, TZ);
    expect(out.changed_fields?.notes).toEqual({
      from: `${head}…`, to: `${head}…`, note: 'The notes differ after the first 200 characters.',
    });
  });

  it('treats an empty note and a missing note as the same', () => {
    expect(changedFieldsEntry({ notes: '' }, { notes: null }, TZ)).toEqual({});
  });

  it('shows the exact instants when two times show as the same local minute (DST)', () => {
    const out = changedFieldsEntry(
      { start_time: '2030-11-03T06:30:00Z' }, { start_time: '2030-11-03T07:30:00Z' }, 'America/Chicago',
    );
    expect(out.changed_fields?.start_time).toEqual({
      from: '2030-11-03T06:30:00Z',
      to: '2030-11-03T07:30:00Z',
      note: 'Both times show as 2030-11-03 01:30 local time; the values are the exact instants.',
    });
  });

  it('reports a change of seconds, or below one millisecond, with the exact instants', () => {
    const seconds = changedFieldsEntry({ start_time: '2030-01-07T16:00:00Z' }, { start_time: '2030-01-07T16:00:30Z' }, TZ);
    expect(seconds.changed_fields?.start_time).toEqual({
      from: '2030-01-07T16:00:00Z',
      to: '2030-01-07T16:00:30Z',
      note: 'Both times show as 2030-01-07 10:00 local time; the values are the exact instants.',
    });
    const micros = changedFieldsEntry(
      { start_time: '2030-01-07T16:00:00.000001+00:00' }, { start_time: '2030-01-07T16:00:00.000002+00:00' }, TZ,
    );
    expect(micros.changed_fields?.start_time?.from).toBe('2030-01-07T16:00:00.000001+00:00');
    expect(changedFieldsEntry(
      { start_time: '2030-01-07T16:00:00.5Z' }, { start_time: '2030-01-07T16:00:00.500000+00:00' }, TZ,
    )).toEqual({});
  });

  it('treats two spellings of one instant as no change', () => {
    expect(changedFieldsEntry({ start_time: '2030-01-07T16:00:00Z' }, { start_time: '2030-01-07T16:00:00+00:00' }, TZ)).toEqual({});
  });

  it('gives no entry for a publish, a delete, or no difference', () => {
    const snap = { start_time: '2030-01-07T16:00:00Z' };
    expect(changedFieldsEntry(null, snap, TZ)).toEqual({});
    expect(changedFieldsEntry(snap, null, TZ)).toEqual({});
    expect(changedFieldsEntry(snap, { ...snap }, TZ)).toEqual({});
  });
});

describe('runPublishWeek', () => {
  it('rejects a call with neither preview nor confirmed', async () => {
    const fake = fakeSupabase(baseTables(), {});
    const out = await runPublishWeek({ week_start: '2030-01-07' }, R, deps(fake));
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('INVALID_REQUEST');
  });

  it('rejects a bad week_start', async () => {
    const fake = fakeSupabase(baseTables(), {});
    const out = await runPublishWeek({ week_start: '2030-02-30', preview: true }, R, deps(fake));
    expect(out.error.code).toBe('INVALID_ARGUMENTS');
  });

  it.each(['2030-13-01', '2030-00-10', '2030-02-30', '', '2030-1-7', null, undefined, 0, -1])(
    'returns INVALID_ARGUMENTS for week_start %j, without a throw',
    async (bad) => {
      const fake = fakeSupabase(baseTables(), {});
      const out = await runPublishWeek({ week_start: bad, preview: true }, R, deps(fake));
      expect(out.ok).toBe(false);
      expect(out.error.code).toBe('INVALID_ARGUMENTS');
      const log = await runGetWeekChangeLog({ week_start: bad }, R, deps(fake));
      expect(log.error.code).toBe('INVALID_ARGUMENTS');
    },
  );

  it('marks the preview incomplete when the exact count is above the 1000-row API cap', async () => {
    // PostgREST max_rows = 1000 (supabase/config.toml): the reply holds 1000 rows
    // even when the week has more. Only the exact count shows the extra drafts.
    const capped = Array.from({ length: 1000 }, (_, i) =>
      draftShift(`d${i}`, BEN, '2030-01-08T15:00:00Z', '2030-01-08T23:00:00Z'));
    const fake = fakeSupabase({ ...baseTables(), shifts: { data: capped, error: null, count: 1001 } }, {
      get_schedule_pending_notifications: { data: [], error: null },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', preview: true }, R, deps(fake));
    expect(out.data.shifts_to_publish).toBe(1000);
    expect(out.data.total_draft_shifts).toBe(1001);
    expect(out.data.data_limits[0]).toContain('1001 draft shifts, more than 1000');
    expect(out.data.message).toContain('The preview is incomplete');
    const shiftCall = fake.calls.find((c) => c.table === 'shifts');
    expect(shiftCall?.filters).toContainEqual(['select', 'id, employee_id, start_time, end_time, position, status', { count: 'exact' }]);
    expect(shiftCall?.filters).toContainEqual(['limit', 1000]);
  });

  it('keeps a complete preview when exactly 1000 drafts exist', async () => {
    const exact = Array.from({ length: 1000 }, (_, i) =>
      draftShift(`d${i}`, BEN, '2030-01-08T15:00:00Z', '2030-01-08T23:00:00Z'));
    const fake = fakeSupabase({ ...baseTables(), shifts: { data: exact, error: null, count: 1000 } }, {
      get_schedule_pending_notifications: { data: [], error: null },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', preview: true }, R, deps(fake));
    expect(out.data.shifts_to_publish).toBe(1000);
    expect(out.data.data_limits).toBeUndefined();
    expect(out.data.message).not.toContain('incomplete');
  });

  it('does not say "nobody to notify" when in-doubt changes remain', async () => {
    const fake = fakeSupabase({ shifts: { data: [], error: null }, employees: { data: [], error: null } }, {
      get_schedule_pending_notifications: { data: [pendingRow({ state: 'in_doubt' })], error: null },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', preview: true }, R, deps(fake));
    expect(out.data.message).not.toContain('nobody to notify');
    expect(out.data.message).toContain('1 change(s) are in doubt');
  });

  it('previews each employee who gets a message and the shifts in it', async () => {
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: { data: [pendingRow({})], error: null },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', preview: true }, R, deps(fake));

    expect(out.ok).toBe(true);
    expect(out.data.preview).toBe(true);
    expect(out.data.tz).toBe(TZ);
    expect(out.data.week).toEqual({ start: '2030-01-07', end: '2030-01-13' });
    expect(out.data.shifts_to_publish).toBe(2);
    expect(out.data.open_shifts_to_publish).toBe(1);
    expect(out.data.recipients).toEqual([
      {
        employee_id: ANA,
        employee_name: 'Ana',
        changes: ['Changed: Mon, Jan 7, 10:00 AM – 6:00 PM → Mon, Jan 7, 11:00 AM – 6:00 PM (Server)'],
      },
      { employee_id: BEN, employee_name: 'Ben', changes: ['New shift: Tue, Jan 8, 9:00 AM – 5:00 PM (Server)'] },
    ]);
    expect(fake.rpc).not.toHaveBeenCalledWith('publish_schedule', expect.anything());
    // The draft read is bounded to the local week and to drafts.
    const shiftsCall = fake.calls.find((c) => c.table === 'shifts')!;
    expect(shiftsCall.filters).toContainEqual(['eq', 'is_published', false]);
    expect(shiftsCall.filters).toContainEqual(['eq', 'restaurant_id', R]);
  });

  it('previews a retry and a new change as two messages, the same as the claim', async () => {
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: {
        data: [
          pendingRow({ state: 'failed', notification_id: 'n-old' }),
          pendingRow({
            change_log_id: 'c2',
            changed_at: '2030-01-04T17:00:00Z',
            shift_before: { employee_id: ANA, start_time: '2030-01-07T17:00:00Z', end_time: '2030-01-08T00:00:00Z', position: 'Server' },
            shift_after: { employee_id: ANA, start_time: '2030-01-07T18:00:00Z', end_time: '2030-01-08T00:00:00Z', position: 'Server' },
          }),
        ],
        error: null,
      },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', preview: true }, R, deps(fake));
    const ana = out.data.recipients.find((r: { employee_id: string }) => r.employee_id === ANA);
    expect(ana.changes).toEqual([
      'Changed: Mon, Jan 7, 10:00 AM – 6:00 PM → Mon, Jan 7, 11:00 AM – 6:00 PM (Server)',
      'Changed: Mon, Jan 7, 11:00 AM – 6:00 PM → Mon, Jan 7, 12:00 PM – 6:00 PM (Server)',
    ]);
  });

  it('names the recipients as candidates whose channels the preview does not check', async () => {
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: { data: [pendingRow({})], error: null },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', preview: true }, R, deps(fake));
    expect(out.data.message).toContain('2 employee(s) are notification candidates');
    expect(out.data.message).toContain('This preview does not check channels');
    expect(out.data.message).not.toMatch(/will notify/i);
  });

  it('leaves out gave_up pairs, which no claim takes again', async () => {
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: { data: [pendingRow({ state: 'gave_up' })], error: null },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', preview: true }, R, deps(fake));
    expect(out.data.recipients.map((r: { employee_id: string }) => r.employee_id)).toEqual([BEN]);
  });

  it('returns "sending" with no wait when the answer deadline has passed', async () => {
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-1', error: null } });
    const invokeNotify = vi.fn(async () => ({ status: 200, body: { sent: 1, failed: 0, recipients: [] } }));
    const out = await runPublishWeek(
      { week_start: '2030-01-07', confirmed: true },
      R,
      deps(fake, { invokeNotify, answerBy: 0, clock: () => 10 }),
    );
    expect(out.data.notifications).toBe('sending');
  });

  it('lists in-doubt pairs apart, and leaves out pairs that a notifier sends now', async () => {
    // Carl has one pair, in state sending, with his own shift snapshots and
    // no draft. Without the sending filter, the preview would list him.
    const CARL = 'emp-carl';
    const carlShift = { employee_id: CARL, start_time: '2030-01-09T16:00:00Z', end_time: '2030-01-10T00:00:00Z', position: 'Cook' };
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: {
        data: [
          pendingRow({ state: 'in_doubt' }),
          pendingRow({
            change_log_id: 'c2',
            employee_id: CARL,
            employee_name: 'Carl',
            shift_id: 's3',
            shift_before: carlShift,
            shift_after: { ...carlShift, start_time: '2030-01-09T17:00:00Z' },
            state: 'sending',
          }),
        ],
        error: null,
      },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', preview: true }, R, deps(fake));
    expect(out.data.unconfirmed).toEqual([{ employee_id: ANA, employee_name: 'Ana', change_log_id: 'c1' }]);
    expect(out.data.recipients.map((r: { employee_id: string }) => r.employee_id)).toEqual([BEN]);
    expect(out.data.recipients.map((r: { employee_id: string }) => r.employee_id)).not.toContain(CARL);
  });

  it('does not read the pending pairs for a quiet preview, so a failed read does not fail it', async () => {
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: { data: null, error: { message: 'boom' } },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', preview: true, notify: false }, R, deps(fake));
    expect(out.ok).toBe(true);
    expect(fake.rpc).not.toHaveBeenCalledWith('get_schedule_pending_notifications', expect.anything());
  });

  it('still fails a preview with notifications when the pending read fails', async () => {
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: { data: null, error: { message: 'boom' } },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', preview: true }, R, deps(fake));
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('PREVIEW_FAILED');
  });

  it('marks the preview incomplete when the pending read fills the 1000-row page', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => pendingRow({ change_log_id: `c${i}` }));
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: { data: rows, error: null },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', preview: true }, R, deps(fake));
    expect(fake.rpc).toHaveBeenCalledWith('get_schedule_pending_notifications', expect.objectContaining({ p_limit: 1000 }));
    expect(out.data.data_limits.join(' ')).toContain('1000 or more pending notification pairs');
    expect(out.data.message).toContain('The preview is incomplete');
  });

  it('leaves a cancelled draft out of the recipients, the same as delivery', async () => {
    const cancelled = { ...draftShift('d1', BEN, '2030-01-08T15:00:00Z', '2030-01-08T23:00:00Z'), status: 'cancelled' };
    const fake = fakeSupabase({ ...baseTables(), shifts: { data: [cancelled], error: null } }, {
      get_schedule_pending_notifications: { data: [], error: null },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', preview: true }, R, deps(fake));
    expect(out.data.shifts_to_publish).toBe(1);
    expect(out.data.recipients).toEqual([]);
  });

  it('rejects a week before 1970, whose end date Date.UTC would read wrong', async () => {
    const fake = fakeSupabase(baseTables(), {});
    const out = await runPublishWeek({ week_start: '0001-01-01', preview: true }, R, deps(fake));
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('INVALID_ARGUMENTS');
    expect(fake.rpc).not.toHaveBeenCalled();
  });

  it('previews no recipients for a quiet publish', async () => {
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: { data: [pendingRow({})], error: null },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', preview: true, notify: false }, R, deps(fake));
    expect(out.data.recipients).toEqual([]);
    expect(out.data.message).toContain('No employee gets a notification');
  });

  it('says so when there is nothing to publish and nobody to notify', async () => {
    const fake = fakeSupabase({ shifts: { data: [], error: null }, employees: { data: [], error: null } }, {
      get_schedule_pending_notifications: { data: [], error: null },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', preview: true }, R, deps(fake));
    expect(out.data.message).toBe('Nothing to publish and nobody to notify for 2030-01-07 to 2030-01-13.');
  });

  it('confirms: calls publish_schedule, then the same notify function as the UI', async () => {
    const order: string[] = [];
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: { data: [], error: null },
      publish_schedule: () => {
        order.push('rpc');
        return { data: 'pub-1', error: null };
      },
    });
    const invokeNotify = vi.fn(async () => {
      order.push('notify');
      return {
        status: 200,
        body: {
          sent: 1,
          failed: 0,
          recipients: [{ employeeId: BEN, employeeName: 'Ben', status: 'sent', channels: ['email'], changes: ['New shift: x'] }],
        },
      };
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));

    expect(order).toEqual(['rpc', 'notify']);
    expect(fake.rpc).toHaveBeenCalledWith('publish_schedule', {
      p_restaurant_id: R,
      p_week_start: '2030-01-07',
      p_week_end: '2030-01-13',
      p_notes: null,
    });
    expect(invokeNotify).toHaveBeenCalledWith({
      publicationId: 'pub-1',
      restaurantId: R,
      weekStart: '2030-01-07',
      weekEnd: '2030-01-13',
    });
    expect(out.data).toMatchObject({
      confirmed: true,
      publication_id: 'pub-1',
      shifts_published: 2,
      notifications: 'done',
      recipients: [{ employee_id: BEN, employee_name: 'Ben', status: 'sent', channels: ['email'], changes: ['New shift: x'] }],
    });
    // The confirm counts drafts and does not re-read the pending pairs.
    expect(fake.rpc).not.toHaveBeenCalledWith('get_schedule_pending_notifications', expect.anything());
  });

  it('reports a notify call that rejects after the publish as a notify error', async () => {
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-1', error: null } });
    const invokeNotify = vi.fn(async () => {
      throw new Error('connection reset');
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.ok).toBe(true);
    expect(out.data.publication_id).toBe('pub-1');
    expect(out.data.notifications).toBe('error');
    expect(out.data.message).toContain('connection reset');
  });

  it('shrinks the notify wait to answer before answerBy', async () => {
    const t = 1_000_000;
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-1', error: null } });
    const invokeNotify = vi.fn(() => new Promise<never>(() => {}));
    const started = Date.now();
    const out = await runPublishWeek(
      { week_start: '2030-01-07', confirmed: true },
      R,
      deps(fake, { invokeNotify, notifyWaitMs: 60_000, answerBy: t + 1_000, clock: () => t }),
    );
    expect(out.data.notifications).toBe('sending');
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('counts retrying pairs as recipients and leaves inactive draft employees out', async () => {
    const tables = baseTables();
    tables.employees = { data: [{ id: BEN, name: 'Ben', status: 'inactive' }], error: null };
    const fake = fakeSupabase(tables, {
      get_schedule_pending_notifications: { data: [pendingRow({ state: 'retrying' })], error: null },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', preview: true }, R, deps(fake));
    expect(out.data.recipients.map((r: { employee_id: string }) => r.employee_id)).toEqual([ANA]);
  });

  it('skips the notify call for a quiet publish', async () => {
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: { data: [], error: null },
      publish_schedule: { data: 'pub-1', error: null },
    });
    const d = deps(fake);
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true, notify: false }, R, d);
    expect(d.invokeNotify).not.toHaveBeenCalled();
    expect(out.data.notifications).toBe('skipped');
  });

  it('reports nothing to send for a republish with no change', async () => {
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: { data: [], error: null },
      publish_schedule: { data: 'pub-2', error: null },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake));
    expect(out.data.notifications).toBe('none');
    expect(out.data.recipients).toEqual([]);
  });

  it('reports unresolved changes when nothing was sent but changes remain', async () => {
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-3', error: null } });
    const invokeNotify = vi.fn(async () => ({ status: 200, body: { sent: 0, failed: 0, nothingToSend: true as const, unresolved: 3, recipients: [] } }));
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.data.notifications).toBe('unresolved');
    expect(out.data.message).toContain('3 employee(s) still have a change with no sent notification');
  });

  it('names other unsent changes after a send that reached everybody it claimed', async () => {
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-4', error: null } });
    const invokeNotify = vi.fn(async () => ({
      status: 200,
      body: { sent: 1, failed: 0, unresolved: 2, recipients: [{ employeeId: BEN, employeeName: 'Ben', status: 'sent' as const, channels: ['email'], changes: ['x'] }] },
    }));
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.data.notifications).toBe('done');
    expect(out.data.unresolved).toBe(2);
    expect(out.data.message).toContain('2 other employee(s) of the week still have a change with no sent notification');
  });

  it('says no_channel when the employees have no email and no device', async () => {
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-7', error: null } });
    const invokeNotify = vi.fn(async () => ({
      status: 200,
      body: {
        sent: 0, failed: 0, skipped: 1, noChannel: 1, nothingToSend: true as const, unresolved: 0,
        recipients: [{ employeeId: BEN, employeeName: 'Ben', status: 'skipped', channels: [], changes: ['New shift: x'], error: 'no channel' }],
      },
    }));
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.data.notifications).toBe('no_channel');
    expect(out.data.message).toContain('1 employee(s) have no email address and no app device');
  });

  it('does not say "nobody has a change" when every claimed row was skipped', async () => {
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-8', error: null } });
    const invokeNotify = vi.fn(async () => ({
      status: 200,
      body: {
        sent: 0, failed: 0, skipped: 1, noChannel: 0, nothingToSend: true as const, unresolved: 0,
        recipients: [{ employeeId: BEN, employeeName: 'Ben', status: 'skipped', channels: [], changes: [], error: 'no visible change' }],
      },
    }));
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.data.notifications).toBe('none');
    expect(out.data.message).toContain('not visible to the employees');
    expect(out.data.message).not.toContain('Nobody has a change');
  });

  it('reads a 409 nothingToSend answer the same as a 200 one', async () => {
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-9', error: null } });
    const invokeNotify = vi.fn(async () => ({
      status: 409,
      body: { sent: 0, failed: 0, nothingToSend: true as const, unresolved: 2, recipients: [] },
    }));
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.data.notifications).toBe('unresolved');
    expect(out.data.unresolved).toBe(2);
  });

  it('says the state is unknown when the unsent-change count failed', async () => {
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-5', error: null } });
    const invokeNotify = vi.fn(async () => ({
      status: 200,
      body: { sent: 0, failed: 0, nothingToSend: true as const, unresolved: null, recipients: [] },
    }));
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.data.notifications).toBe('unknown');
    expect(out.data.unresolved).toBeNull(); // not 0: the count is unknown
  });

  it('keeps unresolved null after a run that sent, when the count failed', async () => {
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-6', error: null } });
    const invokeNotify = vi.fn(async () => ({
      status: 200,
      body: {
        sent: 1, failed: 0, unresolved: null,
        recipients: [{ employeeId: BEN, employeeName: 'Ben', status: 'sent', channels: ['email'], changes: [] }],
      },
    }));
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.data.notifications).toBe('done');
    expect(out.data.unresolved).toBeNull();
    expect(out.data.message).toContain('The check for other unsent changes failed');
  });

  it('returns "sending" when the notify call is slower than the wait, and keeps it alive', async () => {
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: { data: [], error: null },
      publish_schedule: { data: 'pub-1', error: null },
    });
    const waitUntil = vi.fn();
    const invokeNotify = vi.fn(() => new Promise<never>(() => {}));
    const out = await runPublishWeek(
      { week_start: '2030-01-07', confirmed: true },
      R,
      deps(fake, { invokeNotify, waitUntil, notifyWaitMs: 5 }),
    );
    expect(out.data.notifications).toBe('sending');
    expect(out.data.message).toContain('get_pending_notifications');
    expect(waitUntil).toHaveBeenCalledTimes(1);
  });

  it('reports a partial send from a 502 answer', async () => {
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: { data: [], error: null },
      publish_schedule: { data: 'pub-1', error: null },
    });
    const invokeNotify = vi.fn(async () => ({
      status: 502,
      body: { sent: 1, failed: 1, recipients: [
        { employeeId: ANA, employeeName: 'Ana', status: 'failed', channels: [], changes: ['x'], error: 'no channel reached the employee' },
        { employeeId: BEN, employeeName: 'Ben', status: 'sent', channels: ['email'], changes: ['y'] },
      ] },
    }));
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.data.notifications).toBe('partial');
    expect(out.data.message).toContain('1 notified, 1 not reached');
  });

  it('adds the ledger guidance to a partial send with a record that did not save', async () => {
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: { data: [], error: null },
      publish_schedule: { data: 'pub-1', error: null },
    });
    const invokeNotify = vi.fn(async () => ({
      status: 502,
      body: { sent: 1, failed: 1, unconfirmed: 1, unresolved: 0, recipients: [
        { employeeId: ANA, employeeName: 'Ana', status: 'sent', channels: ['email'], changes: ['x'] },
        { employeeId: BEN, employeeName: 'Ben', status: 'failed', channels: [], changes: ['y'], error: 'rejected' },
      ] },
    }));
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.data.notifications).toBe('partial');
    expect(out.data.unconfirmed).toBe(1);
    expect(out.data.message).toContain('1 notified, 1 not reached');
    expect(out.data.message).toContain('1 notification record(s) did not save');
  });

  it('adds the direct-contact step to a mixed send with no-channel employees', async () => {
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-1', error: null } });
    const invokeNotify = vi.fn(async () => ({
      status: 200,
      body: { sent: 1, failed: 0, noChannel: 1, unresolved: 0, recipients: [
        { employeeId: BEN, employeeName: 'Ben', status: 'sent', channels: ['email'], changes: ['y'] },
        { employeeId: ANA, employeeName: 'Ana', status: 'skipped', channels: [], changes: ['x'], error: 'no channel' },
      ] },
    }));
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.data.notifications).toBe('done');
    expect(out.data.message).toContain('1 employee(s) notified');
    expect(out.data.message).toContain('1 employee(s) have no email address and no app device: tell them directly.');
  });

  it('does not say "done" when a notification record did not save', async () => {
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-1', error: null } });
    const invokeNotify = vi.fn(async () => ({
      status: 200,
      body: { sent: 1, failed: 0, unconfirmed: 1, unresolved: 0, recipients: [
        { employeeId: BEN, employeeName: 'Ben', status: 'sent', channels: ['email'], changes: ['y'] },
      ] },
    }));
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.data.notifications).toBe('unconfirmed');
    expect(out.data.unconfirmed).toBe(1);
    expect(out.data.message).toContain('1 employee(s) notified');
    expect(out.data.message).toContain('did not save');
  });

  it('gives recovery guidance when an empty run has a record that did not save', async () => {
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-1', error: null } });
    const invokeNotify = vi.fn(async () => ({
      status: 200,
      body: { nothingToSend: true, sent: 0, failed: 0, unconfirmed: 1, unresolved: 0, recipients: [] },
    }));
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.data.notifications).toBe('unconfirmed');
    expect(out.data.unconfirmed).toBe(1);
    expect(out.data.message).toContain('1 notification record(s) did not save');
    expect(out.data.message).toContain('get_pending_notifications (week_start 2030-01-07)');
  });

  it('names the published week in every pointer to get_pending_notifications', async () => {
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-1', error: null } });
    const invokeNotify = vi.fn(async () => ({ status: 500, body: { error: 'boom' } }));
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.data.message).toContain('get_pending_notifications with week_start 2030-01-07');
  });

  it('gives shifts_published null when the count read runs past answerBy', async () => {
    let t = 1_000_000;
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-1', error: null } });
    // The count read never answers; the bound is the time left before answerBy.
    // The read moves the clock past answerBy while it waits, the same as a
    // slow database: the count uses the whole budget.
    const slow = fake.from;
    fake.client.from = vi.fn((table: string) => {
      const b = slow(table) as Record<string, unknown>;
      if (table === 'schedule_publications') {
        b.then = () => {
          t += 30;
          return new Promise(() => {});
        };
      }
      return b;
    }) as typeof fake.client.from;
    // The notifier never answers, so only the budget can end the wait.
    const invokeNotify = vi.fn(() => new Promise<never>(() => {}));
    const started = Date.now();
    const out = await runPublishWeek(
      { week_start: '2030-01-07', confirmed: true },
      R,
      deps(fake, { invokeNotify, answerBy: t + 30, clock: () => t, notifyWaitMs: 5_000 }),
    );
    expect(out.ok).toBe(true);
    expect(out.data.publication_id).toBe('pub-1');
    expect(out.data.shifts_published).toBeNull();
    // No budget is left after the count, so the tool does not wait for the
    // notifier (notifyWaitMs is 5 s) and reports the send as in progress.
    expect(out.data.notifications).toBe('sending');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('reports a notify error after a committed publish, without a throw', async () => {
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: { data: [], error: null },
      publish_schedule: { data: 'pub-1', error: null },
    });
    const invokeNotify = vi.fn(async () => ({ status: 403, body: { error: 'Access denied' } }));
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.ok).toBe(true);
    expect(out.data.notifications).toBe('error');
    expect(out.data.message).toContain('The schedule is published');
  });

  it('returns the RPC error when the publish fails', async () => {
    const fake = fakeSupabase(baseTables(), {
      get_schedule_pending_notifications: { data: [], error: null },
      publish_schedule: { data: null, error: { message: 'deadlock detected' } },
    });
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake));
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('PUBLISH_FAILED');
  });

  it('maps a publish that the RPC refuses for access to TOOL_PERMISSION_DENIED', async () => {
    const fake = fakeSupabase(baseTables(), {
      publish_schedule: { data: null, error: { message: 'Not authorized to publish schedules for this restaurant' } },
    });
    const invokeNotify = vi.fn();
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('TOOL_PERMISSION_DENIED');
    expect(invokeNotify).not.toHaveBeenCalled();
  });

  it('says that the publish is done but the notify call was refused (403)', async () => {
    const fake = fakeSupabase(baseTables(), { publish_schedule: { data: 'pub-403', error: null } });
    const invokeNotify = vi.fn(async () => ({ status: 403, body: { error: 'Access denied' } }));
    const out = await runPublishWeek({ week_start: '2030-01-07', confirmed: true }, R, deps(fake, { invokeNotify }));
    expect(out.ok).toBe(true);
    expect(out.data.publication_id).toBe('pub-403');
    expect(out.data.notifications).toBe('error');
    expect(out.data.message).toContain('answered 403 (Access denied)');
  });
});

describe('week_start must be a Monday', () => {
  it.each(['2030-01-08', '2030-01-13'])('refuses %s, which is not a Monday', async (day) => {
    const fake = fakeSupabase(baseTables(), {});
    const pub = await runPublishWeek({ week_start: day, preview: true }, R, deps(fake));
    expect(pub.error.code).toBe('INVALID_ARGUMENTS');
    expect(pub.error.message).toContain('Monday');
    const log = await runGetWeekChangeLog({ week_start: day }, R, deps(fake));
    expect(log.error.code).toBe('INVALID_ARGUMENTS');
    const pending = await runGetPendingNotifications({ week_start: day }, R, deps(fake));
    expect(pending.error.code).toBe('INVALID_ARGUMENTS');
    expect(fake.rpc).not.toHaveBeenCalled();
  });
});

describe('runGetWeekChangeLog', () => {
  it('returns each change with actor, local times, tz, and who got a notification', async () => {
    const fake = fakeSupabase({}, {
      get_schedule_week_change_log: {
        data: [
          {
            change_log_id: 'c1',
            change_type: 'updated',
            changed_at: '2030-01-03T17:00:00Z',
            changed_by: 'user-1',
            changed_by_name: 'Jo Manager',
            shift_id: 's1',
            employee_id: ANA,
            employee_name: 'Ana',
            shift_before: { employee_id: ANA, start_time: '2030-01-07T16:00:00Z', end_time: '2030-01-08T00:00:00Z', position: 'Server' },
            shift_after: { employee_id: ANA, start_time: '2030-01-07T17:00:00Z', end_time: '2030-01-08T00:00:00Z', position: 'Server' },
            reason: null,
            tracked: true,
            notified_at: null,
            notifications: [
              { notification_id: 'n1', employee_id: ANA, employee_name: 'Ana', status: 'sent', source: 'shift_change', channels: ['email'], claimed_at: '2030-01-03T17:00:05Z', sent_at: '2030-01-03T17:00:06Z' },
            ],
            pending_employees: [],
          },
          {
            change_log_id: 'c2',
            change_type: 'deleted',
            changed_at: '2030-01-03T18:00:00Z',
            changed_by: null,
            changed_by_name: null,
            shift_id: 's2',
            employee_id: BEN,
            employee_name: 'Ben',
            shift_before: { employee_id: BEN, start_time: '2030-01-08T16:00:00Z', end_time: '2030-01-09T00:00:00Z', position: 'Cook' },
            shift_after: null,
            reason: null,
            tracked: true,
            notified_at: null,
            notifications: [],
            pending_employees: [{ employee_id: BEN, employee_name: 'Ben' }],
          },
        ],
        error: null,
      },
    });
    const out = await runGetWeekChangeLog({ week_start: '2030-01-07' }, R, deps(fake));

    expect(fake.rpc).toHaveBeenCalledWith('get_schedule_week_change_log', {
      p_restaurant_id: R,
      p_from: '2030-01-07',
      p_to: '2030-01-13',
      p_limit: 301,
    });
    expect(out.ok).toBe(true);
    expect(out.data.tz).toBe(TZ);
    expect(out.data.changes[0]).toEqual({
      change_log_id: 'c1',
      change_type: 'updated',
      changed_at: '2030-01-03 11:00',
      changed_by: 'Jo Manager',
      employee: 'Ana',
      before: 'Mon, Jan 7, 10:00 AM – 6:00 PM (Server)',
      after: 'Mon, Jan 7, 11:00 AM – 6:00 PM (Server)',
      changed_fields: { start_time: { from: '2030-01-07 10:00', to: '2030-01-07 11:00' } },
      reason: null,
      notifications: [{ employee: 'Ana', status: 'sent', source: 'shift_change', channels: ['email'], sent_at: '2030-01-03 11:00' }],
    });
    expect(out.data.changes[1].changed_fields).toBeUndefined();
    expect(out.data.changes[1].changed_by).toBe('System');
    expect(out.data.changes[1].notifications).toEqual([]);
    expect(out.data.changes[1].pending_for).toEqual(['Ben']);
  });

  it('marks a pre-ledger row as untracked, with notified_at', async () => {
    const fake = fakeSupabase({}, {
      get_schedule_week_change_log: {
        data: [{
          change_log_id: 'c0', change_type: 'updated', changed_at: '2029-12-01T17:00:00Z', changed_by: 'u', changed_by_name: null, shift_id: 's', employee_id: ANA, employee_name: 'Ana', shift_before: null, shift_after: null,
          reason: null, tracked: false, notified_at: '2029-12-01T17:01:00Z', notifications: [], pending_employees: [],
        }],
        error: null,
      },
    });
    const out = await runGetWeekChangeLog({ week_start: '2030-01-07' }, R, deps(fake));
    expect(out.data.changes[0]).toMatchObject({ changed_by: 'Unknown user', tracked: false, legacy_notified_at: '2029-12-01 11:01' });
    expect(out.data.changes[0].pending_for).toBeUndefined();
  });

  it('requires week_start', async () => {
    const out = await runGetWeekChangeLog({}, R, deps(fakeSupabase({}, {})));
    expect(out.error.code).toBe('INVALID_ARGUMENTS');
  });

  it('returns an access error from the RPC as TOOL_PERMISSION_DENIED', async () => {
    const fake = fakeSupabase({}, {
      get_schedule_week_change_log: { data: null, error: { message: 'Not authorized to view scheduling for restaurant x' } },
    });
    const out = await runGetWeekChangeLog({ week_start: '2030-01-07' }, R, deps(fake));
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('TOOL_PERMISSION_DENIED');
  });
});

describe('runGetPendingNotifications', () => {
  it.each([null, undefined, ''])('reads the default range when week_start is %j', async (value) => {
    const fake = fakeSupabase({}, { get_schedule_pending_notifications: { data: [], error: null } });
    const out = await runGetPendingNotifications({ week_start: value }, R, deps(fake));
    expect(out.ok).toBe(true);
    expect(fake.rpc).toHaveBeenCalledWith('get_schedule_pending_notifications', {
      p_restaurant_id: R,
      p_from: '2030-01-03',
      p_to: '2030-02-28',
      p_limit: 301,
    });
  });

  it.each(['2030-13-01', '2030-00-10', '2030-02-30', '2030-1-7', 0, -1, 20300107])(
    'returns INVALID_ARGUMENTS for week_start %j, without a throw or a read',
    async (bad) => {
      const fake = fakeSupabase({}, { get_schedule_pending_notifications: { data: [], error: null } });
      const out = await runGetPendingNotifications({ week_start: bad }, R, deps(fake));
      expect(out.ok).toBe(false);
      expect(out.error.code).toBe('INVALID_ARGUMENTS');
      expect(fake.rpc).not.toHaveBeenCalled();
    },
  );

  it('reads today to today + 56 days when week_start is absent', async () => {
    const fake = fakeSupabase({}, { get_schedule_pending_notifications: { data: [], error: null } });
    const out = await runGetPendingNotifications({}, R, deps(fake));
    expect(fake.rpc).toHaveBeenCalledWith('get_schedule_pending_notifications', {
      p_restaurant_id: R,
      p_from: '2030-01-03',
      p_to: '2030-02-28',
      p_limit: 301,
    });
    expect(out.data.count).toBe(0);
    expect(out.data.message).toContain('No pending notifications');
  });

  it('lists each pending pair with its state and a count by state', async () => {
    const fake = fakeSupabase({}, {
      get_schedule_pending_notifications: {
        data: [pendingRow({}), pendingRow({
          change_log_id: 'c2', employee_id: BEN, employee_name: 'Ben', state: 'failed', shift_id: 's2',
          shift_before: { employee_id: BEN, start_time: '2030-01-08T15:00:00Z', end_time: '2030-01-08T23:00:00Z', position: 'Cook' },
          shift_after: { employee_id: BEN, start_time: '2030-01-08T16:00:00Z', end_time: '2030-01-08T23:00:00Z', position: 'Cook' },
        })],
        error: null,
      },
    });
    const out = await runGetPendingNotifications({ week_start: '2030-01-07' }, R, deps(fake));
    expect(fake.rpc).toHaveBeenCalledWith('get_schedule_pending_notifications', {
      p_restaurant_id: R,
      p_from: '2030-01-07',
      p_to: '2030-01-13',
      p_limit: 301,
    });
    expect(out.data.tz).toBe(TZ);
    expect(out.data.by_state).toEqual({ pending: 1, failed: 1 });
    expect(out.data.pending[0]).toEqual({
      change_log_id: 'c1',
      employee: 'Ana',
      shift_date: '2030-01-07',
      change_type: 'updated',
      change: 'Changed: Mon, Jan 7, 10:00 AM – 6:00 PM → Mon, Jan 7, 11:00 AM – 6:00 PM (Server)',
      changed_at: '2030-01-03 11:00',
      state: 'pending',
    });
    expect(out.data.pending[1]).toMatchObject({
      change_log_id: 'c2',
      employee: 'Ben',
      change: 'Changed: Tue, Jan 8, 9:00 AM – 5:00 PM → Tue, Jan 8, 10:00 AM – 5:00 PM (Cook)',
      state: 'failed',
    });
  });
});

describe('scheduleTimeZone', () => {
  it('keeps a valid zone', () => {
    expect(scheduleTimeZone('America/New_York')).toBe('America/New_York');
  });
  it('falls back to UTC, the rule of the SQL, not to America/Chicago', () => {
    expect(scheduleTimeZone(null)).toBe('UTC');
    expect(scheduleTimeZone('')).toBe('UTC');
    expect(scheduleTimeZone('Not/AZone')).toBe('UTC');
  });
});

describe('row caps in the database', () => {
  const changeRow = (i: number) => ({
    change_log_id: `c${i}`, change_type: 'updated', changed_at: '2030-01-03T17:00:00Z', changed_by: null,
    changed_by_name: null, shift_id: `s${i}`, employee_id: ANA, employee_name: 'Ana', shift_before: null, shift_after: null,
    reason: null, tracked: true, notified_at: null, notifications: [], pending_employees: [],
  });

  it('says that the change log is cut when the database returns the extra row', async () => {
    const fake = fakeSupabase({}, { get_schedule_week_change_log: { data: Array.from({ length: 301 }, (_, i) => changeRow(i)), error: null } });
    const out = await runGetWeekChangeLog({ week_start: '2030-01-07' }, R, deps(fake));
    expect(out.data.changes).toHaveLength(300);
    expect(out.data.data_limits[0]).toContain('more than 300 changes');
  });

  it('says that the pending list is cut, and counts only the rows it shows', async () => {
    const rows = Array.from({ length: 301 }, (_, i) => pendingRow({ change_log_id: `c${i}` }));
    const fake = fakeSupabase({}, { get_schedule_pending_notifications: { data: rows, error: null } });
    const out = await runGetPendingNotifications({ week_start: '2030-01-07' }, R, deps(fake));
    expect(out.data.count).toBe(300);
    expect(out.data.pending).toHaveLength(300);
    expect(out.data.data_limits[0]).toContain('more than 300 pending pairs');
  });
});
