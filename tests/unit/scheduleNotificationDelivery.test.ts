import { describe, it, expect, vi } from 'vitest';
import {
  buildChangeLines,
  summarizeLines,
  deliverClaimed,
  claimNotifications,
  summarizeOutcomes,
  buildNotifyResponse,
  describeShift,
  countUnsentEmployees,
  countOpenEmployees,
  emptyClaimAnswer,
  notifyHttpStatus,
  publicationMatchesWeek,
  claimScope,
  nothingToSend,
  NO_CHANNEL_ERROR,
  emailResultToChannel,
  pushResultToChannel,
  inProgressEmployees,
  unsentOtherEmployees,
  openEmployeesOrUnknown,
  PENDING_READ_LIMIT,
  type DeliveryChange,
  type DeliveryEmployee,
  type DeliverDeps,
  type ClaimedNotification,
  type DeliveryOutcome,
} from '../../supabase/functions/_shared/scheduleNotificationDelivery';

const TZ = 'America/Chicago';
const ANA = 'emp-ana';
const BEN = 'emp-ben';

// Monday 2030-01-07 in Chicago (UTC-6).
const shift = (employeeId: string, startUtc: string, endUtc: string, extra: Record<string, unknown> = {}) => ({
  employee_id: employeeId,
  start_time: startUtc,
  end_time: endUtc,
  position: 'Server',
  is_published: true,
  ...extra,
});

const change = (over: Partial<DeliveryChange>): DeliveryChange => ({
  id: 'c1',
  shift_id: 's1',
  change_type: 'published',
  changed_at: '2030-01-01T10:00:00Z',
  before_data: null,
  after_data: null,
  ...over,
});

describe('buildChangeLines', () => {
  it('describes a published shift as a new shift in local time', () => {
    const lines = buildChangeLines(
      [change({ after_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z') })],
      ANA,
      TZ,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0].kind).toBe('added');
    expect(lines[0].text).toBe('New shift: Mon, Jan 7, 10:00 AM – 6:00 PM (Server)');
  });

  it('describes a time change with the old and the new time', () => {
    const lines = buildChangeLines(
      [
        change({
          change_type: 'updated',
          before_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z'),
          after_data: shift(ANA, '2030-01-07T17:00:00Z', '2030-01-08T00:00:00Z'),
        }),
      ],
      ANA,
      TZ,
    );
    expect(lines[0].kind).toBe('changed');
    expect(lines[0].text).toBe(
      'Changed: Mon, Jan 7, 10:00 AM – 6:00 PM → Mon, Jan 7, 11:00 AM – 6:00 PM (Server)',
    );
  });

  it('tells the old employee that a reassigned shift is removed, and the new one that it is new', () => {
    const reassign = change({
      change_type: 'updated',
      before_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z'),
      after_data: shift(BEN, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z'),
    });
    expect(buildChangeLines([reassign], ANA, TZ)[0].kind).toBe('removed');
    expect(buildChangeLines([reassign], BEN, TZ)[0].kind).toBe('added');
  });

  it('describes a deleted shift as removed', () => {
    const lines = buildChangeLines(
      [change({ change_type: 'deleted', before_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z') })],
      ANA,
      TZ,
    );
    expect(lines[0].text).toBe('Removed: Mon, Jan 7, 10:00 AM – 6:00 PM (Server)');
  });

  it('folds two changes of one shift into one line (first before, last after)', () => {
    const lines = buildChangeLines(
      [
        change({
          id: 'c2',
          change_type: 'updated',
          changed_at: '2030-01-01T11:00:00Z',
          before_data: shift(ANA, '2030-01-07T17:00:00Z', '2030-01-08T00:00:00Z'),
          after_data: shift(ANA, '2030-01-07T18:00:00Z', '2030-01-08T00:00:00Z'),
        }),
        change({
          id: 'c1',
          change_type: 'updated',
          changed_at: '2030-01-01T10:00:00Z',
          before_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z'),
          after_data: shift(ANA, '2030-01-07T17:00:00Z', '2030-01-08T00:00:00Z'),
        }),
      ],
      ANA,
      TZ,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toContain('10:00 AM – 6:00 PM → Mon, Jan 7, 12:00 PM – 6:00 PM');
  });

  it('drops a shift whose changes cancel out (added, then deleted)', () => {
    const lines = buildChangeLines(
      [
        change({ id: 'c1', after_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z') }),
        change({
          id: 'c2',
          change_type: 'deleted',
          changed_at: '2030-01-01T11:00:00Z',
          before_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z'),
        }),
      ],
      ANA,
      TZ,
    );
    expect(lines).toEqual([]);
  });

  it('says "Updated" when the window and position stay the same (for example, a notes change)', () => {
    const lines = buildChangeLines(
      [change({
        change_type: 'updated',
        before_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z', { notes: 'a' }),
        after_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z', { notes: 'b' }),
      })],
      ANA,
      TZ,
    );
    expect(lines[0].text).toBe('Updated: Mon, Jan 7, 10:00 AM – 6:00 PM (Server)');
  });

  it('describes a cancelled shift as removed', () => {
    const lines = buildChangeLines(
      [change({
        change_type: 'updated',
        before_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z'),
        after_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z', { status: 'cancelled' }),
      })],
      ANA,
      TZ,
    );
    expect(lines[0].kind).toBe('removed');
  });

  it('sorts lines by shift start', () => {
    const lines = buildChangeLines(
      [
        change({ id: 'c1', shift_id: 's-late', after_data: shift(ANA, '2030-01-09T16:00:00Z', '2030-01-10T00:00:00Z') }),
        change({ id: 'c2', shift_id: 's-early', after_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z') }),
      ],
      ANA,
      TZ,
    );
    expect(lines.map((l) => l.shiftId)).toEqual(['s-early', 's-late']);
  });
});

describe('summarizeLines', () => {
  it('uses the one line as the push body', () => {
    expect(summarizeLines([{ shiftId: 's', kind: 'added', text: 'New shift: X', sortKey: '' }])).toEqual({
      title: 'Schedule update',
      body: 'New shift: X',
    });
  });

  it('counts several lines', () => {
    const line = { shiftId: 's', kind: 'added' as const, text: 'x', sortKey: '' };
    expect(summarizeLines([line, line, line]).body).toBe('3 changes to your schedule. Open the app to see them.');
  });
});

const employees: DeliveryEmployee[] = [
  { id: ANA, name: 'Ana', email: 'ana@example.com', user_id: 'user-ana' },
  { id: BEN, name: 'Ben', email: null, user_id: null },
];

const changes: DeliveryChange[] = [
  change({ id: 'c-ana', shift_id: 's1', after_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z') }),
  change({ id: 'c-ben', shift_id: 's2', after_data: shift(BEN, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z') }),
];

function makeDeps(over: Partial<DeliverDeps> = {}): DeliverDeps {
  return {
    timeZone: TZ,
    loadChanges: vi.fn(async (ids: string[]) => changes.filter((c) => ids.includes(c.id))),
    loadEmployees: vi.fn(async (ids: string[]) => employees.filter((e) => ids.includes(e.id))),
    sendEmail: vi.fn(async () => 'sent' as const),
    sendPush: vi.fn(async () => 'sent' as const),
    mark: vi.fn(async () => undefined),
    sleep: vi.fn(async () => undefined),
    now: () => 0,
    ...over,
  };
}

const claim = (id: string, employeeId: string, ids: string[]): ClaimedNotification => ({
  notification_id: id,
  employee_id: employeeId,
  change_log_ids: ids,
  reclaimed: false,
  attempt: 1,
});

describe('deliverClaimed', () => {
  it('sends each claimed row once and marks it sent with the channels that went out', async () => {
    const deps = makeDeps();
    const out = await deliverClaimed([claim('n1', ANA, ['c-ana'])], deps);

    expect(deps.sendEmail).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deps.sendEmail).mock.calls[0][2]).toBe('n1'); // idempotency key = row id
    expect(vi.mocked(deps.sendPush).mock.calls[0][2]).toBe('n1'); // push tag = row id
    expect(deps.mark).toHaveBeenCalledWith('n1', 'sent', ['email', 'push'], null, false, 1);
    expect(out[0]).toMatchObject({ notificationId: 'n1', employeeName: 'Ana', status: 'sent', channels: ['email', 'push'] });
  });

  it('skips, not fails, an employee with no email and no user: a retry cannot reach them', async () => {
    const deps = makeDeps();
    const out = await deliverClaimed([claim('n2', BEN, ['c-ben'])], deps);

    expect(deps.sendEmail).not.toHaveBeenCalled();
    expect(deps.sendPush).not.toHaveBeenCalled();
    expect(deps.mark).toHaveBeenCalledWith('n2', 'skipped', [], NO_CHANNEL_ERROR, false, 1);
    expect(out[0].status).toBe('skipped');
  });

  it('skips when the restaurant turns off both channels', async () => {
    const deps = makeDeps({ sendEmail: null, sendPush: null });
    await deliverClaimed([claim('n1', ANA, ['c-ana'])], deps);
    expect(deps.mark).toHaveBeenCalledWith('n1', 'skipped', [], NO_CHANNEL_ERROR, false, 1);
  });

  it('skips when only email is on and the employee has no email address', async () => {
    const deps = makeDeps({
      sendPush: null,
      loadEmployees: vi.fn(async () => [{ id: ANA, name: 'Ana', email: null, user_id: 'user-ana' }]),
    });
    await deliverClaimed([claim('n1', ANA, ['c-ana'])], deps);
    expect(deps.sendEmail).not.toHaveBeenCalled();
    expect(deps.mark).toHaveBeenCalledWith('n1', 'skipped', [], NO_CHANNEL_ERROR, false, 1);
  });

  it('skips when only push is on and the employee has no user', async () => {
    const deps = makeDeps({
      sendEmail: null,
      loadEmployees: vi.fn(async () => [{ id: ANA, name: 'Ana', email: 'ana@example.com', user_id: null }]),
    });
    await deliverClaimed([claim('n1', ANA, ['c-ana'])], deps);
    expect(deps.sendPush).not.toHaveBeenCalled();
    expect(deps.mark).toHaveBeenCalledWith('n1', 'skipped', [], NO_CHANNEL_ERROR, false, 1);
  });

  it('skips when push has no device and email is off', async () => {
    const deps = makeDeps({ sendEmail: null, sendPush: vi.fn(async () => 'unavailable' as const) });
    await deliverClaimed([claim('n1', ANA, ['c-ana'])], deps);
    expect(deps.sendPush).toHaveBeenCalled();
    expect(deps.mark).toHaveBeenCalledWith('n1', 'skipped', [], NO_CHANNEL_ERROR, false, 1);
  });

  it('fails, not skips, when email is rejected and push has no device', async () => {
    const deps = makeDeps({
      sendEmail: vi.fn(async () => 'failed' as const),
      sendPush: vi.fn(async () => 'unavailable' as const),
    });
    await deliverClaimed([claim('n1', ANA, ['c-ana'])], deps);
    expect(deps.mark).toHaveBeenCalledWith('n1', 'failed', [], 'no channel reached the employee', false, 1);
  });

  it('defers, not fails, when the budget ends after a rejected email and before push', async () => {
    let t = 0;
    const deps = makeDeps({
      budgetMs: 100,
      now: () => t,
      sendEmail: vi.fn(async () => { t += 100; return 'failed' as const; }),
    });
    await deliverClaimed([claim('n1', ANA, ['c-ana'])], deps);
    expect(deps.sendPush).not.toHaveBeenCalled();
    expect(deps.mark).toHaveBeenCalledWith('n1', 'deferred', [], 'send budget exhausted', false, 1);
  });

  it('defers when the email sender reports that the budget ended before the send', async () => {
    const deps = makeDeps({ sendEmail: vi.fn(async () => 'deferred' as const), sendPush: null });
    await deliverClaimed([claim('n1', ANA, ['c-ana'])], deps);
    expect(deps.mark).toHaveBeenCalledWith('n1', 'deferred', [], 'send budget exhausted', false, 1);
  });

  it('marks sent with one channel when the other fails', async () => {
    const deps = makeDeps({ sendEmail: vi.fn(async () => 'failed' as const) });
    await deliverClaimed([claim('n1', ANA, ['c-ana'])], deps);
    expect(deps.mark).toHaveBeenCalledWith('n1', 'sent', ['push'], null, false, 1);
  });

  it('records the mark only after the provider answers (TLA+ RecordAfter)', async () => {
    // The provider answer stays open until the test resolves it, so a mark
    // that runs before the answer is seen.
    let answer: (value: 'sent') => void = () => {};
    const providerAnswer = new Promise<'sent'>((resolve) => {
      answer = resolve;
    });
    let started: () => void = () => {};
    const sendStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const deps = makeDeps({
      sendEmail: vi.fn(() => {
        started();
        return providerAnswer;
      }),
      sendPush: null,
    });
    const run = deliverClaimed([claim('n1', ANA, ['c-ana'])], deps);
    await sendStarted;
    await Promise.resolve();
    expect(deps.mark).not.toHaveBeenCalled();
    answer('sent');
    await run;
    expect(deps.mark).toHaveBeenCalledTimes(1);
    expect(deps.mark).toHaveBeenCalledWith('n1', 'sent', ['email'], null, false, 1);
  });

  it('keeps the send result when the mark is not recorded, and goes on with the next row', async () => {
    const reachable: DeliveryEmployee[] = [employees[0], { ...employees[1], email: 'ben@example.com' }];
    const mark = vi
      .fn<DeliverDeps['mark']>()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('network'));
    const deps = makeDeps({
      loadEmployees: vi.fn(async () => reachable),
      sendPush: null,
      mark,
    });
    const outcomes = await deliverClaimed([claim('n1', ANA, ['c-ana']), claim('n2', BEN, ['c-ben'])], deps);
    expect(deps.sendEmail).toHaveBeenCalledTimes(2);
    expect(outcomes.map((o) => [o.status, o.recorded])).toEqual([
      ['sent', false],
      ['sent', false],
    ]);
    const body = buildNotifyResponse(outcomes, 0);
    expect(body).toMatchObject({ sent: 2, failed: 0, unconfirmed: 2, success: true });
  });

  it('marks a thrown send as an uncertain failure, and goes on with the next row', async () => {
    // Ben gets an email address here, so the second row can succeed.
    const reachable: DeliveryEmployee[] = [employees[0], { ...employees[1], email: 'ben@example.com' }];
    const sendEmail = vi.fn(async (employee: DeliveryEmployee) => {
      if (employee.id === ANA) throw new Error('boom');
      return 'sent' as const;
    });
    const deps = makeDeps({
      loadEmployees: vi.fn(async () => reachable),
      sendEmail,
      sendPush: null,
    });
    const out = await deliverClaimed([claim('n1', ANA, ['c-ana']), claim('n2', BEN, ['c-ben'])], deps);
    expect(out.map((o) => o.status)).toEqual(['failed', 'sent']);
    expect(deps.mark).toHaveBeenCalledWith('n1', 'failed', [], 'boom', true, 1);
    expect(deps.mark).toHaveBeenCalledWith('n2', 'sent', ['email'], null, false, 1);
  });

  it('marks a row with no visible change as skipped, with no send', async () => {
    const deps = makeDeps({
      loadChanges: vi.fn(async () => [
        change({ id: 'x1', after_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z') }),
        change({ id: 'x2', change_type: 'deleted', changed_at: '2030-01-01T11:00:00Z', before_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z') }),
      ]),
    });
    await deliverClaimed([claim('n1', ANA, ['x1', 'x2'])], deps);
    expect(deps.sendEmail).not.toHaveBeenCalled();
    expect(deps.mark).toHaveBeenCalledWith('n1', 'skipped', [], 'no visible change', false, 1);
  });

  it('defers the rest when the time budget runs out, without a send', async () => {
    let t = 0;
    const deps = makeDeps({ now: () => t, budgetMs: 1000, sendEmail: vi.fn(async () => { t += 2000; return 'sent' as const; }) });
    const out = await deliverClaimed([claim('n1', ANA, ['c-ana']), claim('n3', ANA, ['c-ana'])], deps);
    expect(out.map((o) => o.status)).toEqual(['sent', 'deferred']);
    expect(deps.mark).toHaveBeenLastCalledWith('n3', 'deferred', [], 'send budget exhausted', false, 1);
  });

  it('skips the push when the email used up the budget', async () => {
    let t = 0;
    const deps = makeDeps({ now: () => t, budgetMs: 1000, sendEmail: vi.fn(async () => { t += 2000; return 'sent' as const; }) });
    await deliverClaimed([claim('n1', ANA, ['c-ana'])], deps);
    expect(deps.sendPush).not.toHaveBeenCalled();
    expect(deps.mark).toHaveBeenCalledWith('n1', 'sent', ['email'], null, false, 1);
  });

  it('passes the rest of the run budget to the sender', async () => {
    let t = 0;
    const sendEmail = vi.fn(async (..._args: unknown[]) => 'sent' as const);
    const deps = makeDeps({
      now: () => t,
      budgetMs: 1000,
      sendEmail,
      sendPush: null,
      // The run captured its start at t = 0; the load takes 250 ms.
      loadChanges: vi.fn(async (ids: string[]) => {
        t += 250;
        return changes.filter((c) => ids.includes(c.id));
      }),
    });
    await deliverClaimed([claim('n1', ANA, ['c-ana'])], deps);
    expect(sendEmail.mock.calls[0][3]).toBe(750);
  });

  it('reads a shift that comes back from cancelled as a new shift', () => {
    const lines = buildChangeLines(
      [change({
        change_type: 'updated',
        before_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z', { status: 'cancelled' }),
        after_data: shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z', { status: 'scheduled' }),
      })],
      ANA,
      TZ,
    );
    expect(lines[0].kind).toBe('added');
  });

  it('marks a timed-out email as an uncertain failure', async () => {
    const deps = makeDeps({ sendEmail: vi.fn(async () => 'uncertain' as const), sendPush: null });
    await deliverClaimed([claim('n1', ANA, ['c-ana'])], deps);
    expect(deps.mark).toHaveBeenCalledWith('n1', 'failed', [], 'no answer from the provider', true, 1);
  });

  it('gives every row back when a load fails, then throws', async () => {
    const deps = makeDeps({ loadChanges: vi.fn(async () => { throw new Error('414'); }) });
    await expect(deliverClaimed([claim('n1', ANA, ['c-ana']), claim('n2', BEN, ['c-ben'])], deps)).rejects.toThrow('414');
    expect(deps.sendEmail).not.toHaveBeenCalled();
    expect(deps.mark).toHaveBeenCalledWith('n1', 'deferred', [], 'load failed: 414', false, 1);
    expect(deps.mark).toHaveBeenCalledWith('n2', 'deferred', [], 'load failed: 414', false, 1);
  });

  it('never sleeps past the run budget, and defers the row when it runs out', async () => {
    let t = 0;
    const deps = makeDeps({
      intervalMs: 500,
      budgetMs: 300,
      now: () => t,
      sendEmail: vi.fn(async () => { t += 200; return 'sent' as const; }),
      sleep: vi.fn(async (ms: number) => { t += ms; }),
    });
    const out = await deliverClaimed([claim('n1', ANA, ['c-ana']), claim('n3', ANA, ['c-ana'])], deps);
    // 100 ms of budget left after the first email: sleep 100, not 300.
    expect(deps.sleep).toHaveBeenCalledWith(100);
    expect(out.map((o) => o.status)).toEqual(['sent', 'deferred']);
  });

  it('paces email sends from the start of the last email', async () => {
    let t = 0;
    const deps = makeDeps({ intervalMs: 500, now: () => t, sendEmail: vi.fn(async () => { t += 200; return 'sent' as const; }) });
    await deliverClaimed([claim('n1', ANA, ['c-ana']), claim('n3', ANA, ['c-ana'])], deps);
    expect(deps.sleep).toHaveBeenCalledWith(300);
  });

  it('does not sleep when the last email took longer than the interval', async () => {
    let t = 0;
    const deps = makeDeps({ intervalMs: 500, now: () => t, sendEmail: vi.fn(async () => { t += 900; return 'sent' as const; }) });
    await deliverClaimed([claim('n1', ANA, ['c-ana']), claim('n3', ANA, ['c-ana'])], deps);
    expect(deps.sleep).not.toHaveBeenCalled();
  });

  it('does nothing and loads nothing for an empty claim list', async () => {
    const deps = makeDeps();
    expect(await deliverClaimed([], deps)).toEqual([]);
    expect(deps.loadChanges).not.toHaveBeenCalled();
  });
});

describe('summarizeOutcomes and buildNotifyResponse', () => {
  const outcome = (
    status: 'sent' | 'skipped' | 'failed' | 'deferred',
    employeeId = `e-${status}`,
    error: string | null = null,
  ): DeliveryOutcome => ({
    notificationId: `n-${status}-${employeeId}`, employeeId, employeeName: 'E', status, channels: [], lines: [], error,
    recorded: true,
  });

  it('counts each status and answers 200 when nobody was missed', () => {
    expect(summarizeOutcomes([outcome('sent'), outcome('skipped')])).toEqual({
      sent: 1, skipped: 1, noChannel: 0, failedRows: 0, deferred: 0, unconfirmed: 0, notReached: 0, totalEmployees: 2, httpStatus: 200,
    });
  });

  it('counts the skipped employees that no channel can reach', () => {
    const s = summarizeOutcomes([outcome('skipped', 'ana', NO_CHANNEL_ERROR), outcome('skipped', 'ben', 'no visible change')]);
    expect(s).toMatchObject({ skipped: 2, noChannel: 1, sent: 0, notReached: 0 });
  });

  it('counts a no-channel row even when the same employee has a sent row', () => {
    // Push-only: row 1 went out by push, row 2 found no device and is final.
    const s = summarizeOutcomes([outcome('sent', 'ana'), { ...outcome('skipped', 'ana', NO_CHANNEL_ERROR), notificationId: 'n-2' }]);
    expect(s).toMatchObject({ sent: 1, skipped: 0, noChannel: 1, totalEmployees: 1 });
  });

  it('says nothingToSend when every row was skipped, so the UI does not say "notified"', () => {
    const body = buildNotifyResponse([outcome('skipped', 'ana', NO_CHANNEL_ERROR)], 0, 0);
    expect(body).toMatchObject({ nothingToSend: true, sent: 0, failed: 0, skipped: 1, noChannel: 1, success: true });
  });

  it('does not say nothingToSend when a row went out', () => {
    expect(buildNotifyResponse([outcome('sent'), outcome('skipped')], 0, 0).nothingToSend).toBeUndefined();
  });

  it('counts distinct employees, not notification rows', () => {
    // One employee: a row taken back and a new row, both sent.
    const s = summarizeOutcomes([outcome('sent', 'ana'), { ...outcome('sent', 'ana'), notificationId: 'n-2' }]);
    expect(s).toMatchObject({ sent: 1, totalEmployees: 1, notReached: 0 });
  });

  it('counts an employee with one sent and one failed row as sent and not reached', () => {
    const s = summarizeOutcomes([outcome('sent', 'ana'), outcome('failed', 'ana')]);
    expect(s).toMatchObject({ sent: 1, notReached: 1, totalEmployees: 1, httpStatus: 502 });
  });

  it('answers 502 when a row failed or was deferred', () => {
    expect(summarizeOutcomes([outcome('sent'), outcome('deferred')]).httpStatus).toBe(502);
    expect(summarizeOutcomes([outcome('failed')]).httpStatus).toBe(502);
  });

  it('reports failed + deferred as failed, and skipped apart from sent', () => {
    const body = buildNotifyResponse([outcome('sent'), outcome('skipped'), outcome('failed'), outcome('deferred')], 2);
    expect(body).toMatchObject({ success: false, sent: 1, skipped: 1, failed: 2, deferred: 1, pushSent: 2, totalEmployees: 4 });
    expect(body.recipients.map((r) => r.status)).toEqual(['sent', 'skipped', 'failed', 'deferred']);
  });
});

describe('describeShift', () => {
  it('names the window and the position', () => {
    expect(describeShift(shift(ANA, '2030-01-07T16:00:00Z', '2030-01-08T00:00:00Z'), TZ)).toBe('Mon, Jan 7, 10:00 AM – 6:00 PM (Server)');
  });
  it('returns null for no snapshot', () => {
    expect(describeShift(null, TZ)).toBeNull();
  });
});

describe('claimNotifications', () => {
  it('calls the claim RPC with the scope and returns its rows', async () => {
    const rows = [claim('n1', ANA, ['c-ana'])];
    const rpc = vi.fn(async () => ({ data: rows, error: null }));
    const out = await claimNotifications({ rpc }, {
      restaurantId: 'r1',
      from: '2030-01-07',
      to: '2030-01-13',
      source: 'publish',
      publicationId: 'p1',
    });
    expect(rpc).toHaveBeenCalledWith('claim_schedule_notifications', {
      p_restaurant_id: 'r1',
      p_from: '2030-01-07',
      p_to: '2030-01-13',
      p_source: 'publish',
      p_publication_id: 'p1',
      p_change_log_id: null,
    });
    expect(out).toEqual(rows);
  });

  it('logs when the mark finds the row no longer claimed', async () => {
    const { markNotification } = await import('../../supabase/functions/_shared/scheduleNotificationDelivery');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const rpc = vi.fn(async () => ({ data: false, error: null }));
      await expect(markNotification({ rpc }, 'n1', 'sent', ['email'], null, false)).resolves.toBe(false);
      expect(rpc).toHaveBeenCalledWith('mark_schedule_notification', {
        p_id: 'n1', p_status: 'sent', p_channels: ['email'], p_error: null, p_uncertain: false, p_attempt: null,
      });
      expect(err).toHaveBeenCalledWith(expect.stringContaining('no longer claimed'));
    } finally {
      err.mockRestore();
    }
  });

  it('throws on an RPC error', async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: 'nope' } }));
    await expect(
      claimNotifications({ rpc }, { restaurantId: 'r1', from: null, to: null, source: 'shift_change', changeLogId: 'c1' }),
    ).rejects.toThrow('claim_schedule_notifications failed: nope');
  });
});

describe('countUnsentEmployees', () => {
  const NOW = Date.parse('2030-01-03T18:00:00Z');
  const link = (employee_id: string, status: string | null, claimed_at: string | null = null, asArray = false) => {
    const row = status === null ? null : { status, claimed_at };
    return { employee_id, schedule_notifications: asArray && row ? [row] : row };
  };

  it('counts nothing when every row is sent or skipped', () => {
    expect(countUnsentEmployees([link('a', 'sent'), link('b', 'skipped')], NOW)).toBe(0);
  });

  it('counts a failed row', () => {
    expect(countUnsentEmployees([link('a', 'failed'), link('b', 'sent')], NOW)).toBe(1);
  });

  it('does not count a live claim of another run', () => {
    expect(countUnsentEmployees([link('a', 'claimed', '2030-01-03T17:55:00Z')], NOW)).toBe(0);
  });

  it('counts a stale claim (older than 10 minutes)', () => {
    expect(countUnsentEmployees([link('a', 'claimed', '2030-01-03T17:40:00Z')], NOW)).toBe(1);
  });

  it('reads the array shape and the object shape, and counts a missing row', () => {
    expect(countUnsentEmployees([link('a', 'failed', null, true), link('b', 'sent', null, true), link('c', null)], NOW)).toBe(2);
  });

  it('counts each employee once', () => {
    expect(countUnsentEmployees([link('a', 'failed'), link('a', 'failed')], NOW)).toBe(1);
  });
});

describe('emptyClaimAnswer', () => {
  it('answers 200 alreadyNotified when every employee is done', () => {
    expect(emptyClaimAnswer([{ employee_id: 'a', schedule_notifications: { status: 'sent' } }])).toEqual({
      status: 200,
      body: { sent: 0, failed: 0, alreadyNotified: true },
    });
  });

  it('answers 409 nothingToSend with the open count, and does not count it again as failed', () => {
    const answer = emptyClaimAnswer([{ employee_id: 'a', schedule_notifications: { status: 'failed' } }]);
    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({ nothingToSend: true, unresolved: 1, failed: 0, sent: 0 });
  });
});

describe('emptyClaimAnswer with a live claim', () => {
  const NOW = Date.parse('2030-01-03T18:00:00Z');
  it('answers 409 inProgress, not alreadyNotified, when another run holds the row', () => {
    const answer = emptyClaimAnswer(
      [
        { employee_id: 'a', schedule_notifications: { status: 'claimed', claimed_at: '2030-01-03T17:58:00Z' } },
        { employee_id: 'b', schedule_notifications: { status: 'sent' } },
      ],
      NOW,
    );
    expect(answer).toEqual({ status: 409, body: { sent: 0, failed: 0, inProgress: 1 } });
  });

  it('reports the open count first when a row is open and another is in progress', () => {
    const answer = emptyClaimAnswer(
      [
        { employee_id: 'a', schedule_notifications: { status: 'claimed', claimed_at: '2030-01-03T17:58:00Z' } },
        { employee_id: 'b', schedule_notifications: { status: 'failed' } },
      ],
      NOW,
    );
    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({ nothingToSend: true, unresolved: 1 });
  });
});

describe('inProgressEmployees and unsentOtherEmployees', () => {
  const NOW = Date.parse('2030-01-03T18:00:00Z');
  const links = [
    { employee_id: 'run', schedule_notifications: { status: 'failed' } },
    { employee_id: 'gave-up', schedule_notifications: { status: 'failed' } },
    { employee_id: 'live', schedule_notifications: { status: 'claimed', claimed_at: '2030-01-03T17:59:00Z' } },
    { employee_id: 'done', schedule_notifications: { status: 'sent' } },
  ];

  it('counts the live claims only', () => {
    expect(inProgressEmployees(links, NOW)).toBe(1);
  });

  it('counts the open and the in-progress employees outside this run', () => {
    expect(unsentOtherEmployees(links, new Set(['run']), NOW)).toBe(2);
  });

  it('counts nothing when every other employee is done', () => {
    expect(unsentOtherEmployees([links[0], links[3]], new Set(['run']), NOW)).toBe(0);
  });
});

describe('openEmployeesOrUnknown', () => {
  it('counts the open employees of a short read', () => {
    expect(openEmployeesOrUnknown([{ employee_id: 'a', notification_id: null, state: 'gave_up' }], new Set())).toBe(1);
  });

  it('gives null for a full page: more open pairs can exist after it', () => {
    const rows = Array.from({ length: PENDING_READ_LIMIT }, () => ({ employee_id: 'a', notification_id: null, state: 'gave_up' }));
    expect(openEmployeesOrUnknown(rows, new Set())).toBeNull();
  });
});

describe('deliverClaimed load failure', () => {
  it('releases every row even when one release fails, and keeps the load error', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const mark = vi
        .fn<DeliverDeps['mark']>()
        .mockRejectedValueOnce(new Error('release down'))
        .mockResolvedValue(true);
      const deps = makeDeps({ loadChanges: vi.fn(async () => { throw new Error('load down'); }), mark });
      await expect(deliverClaimed([claim('n1', ANA, ['c-ana']), claim('n2', BEN, ['c-ben'])], deps)).rejects.toThrow('load down');
      expect(mark).toHaveBeenCalledTimes(2);
      // n1 (whose release fails) and then n2 each get one deferred release,
      // with the attempt of their own claim.
      expect(mark).toHaveBeenNthCalledWith(1, 'n1', 'deferred', [], expect.stringContaining('load failed: load down'), false, 1);
      expect(mark).toHaveBeenNthCalledWith(2, 'n2', 'deferred', [], expect.stringContaining('load failed: load down'), false, 1);
      expect(err).toHaveBeenCalledWith(expect.stringContaining('release failed for n1'));
    } finally {
      err.mockRestore();
    }
  });
});

describe('openEmployeesOrUnknown with another run', () => {
  it('gives null when another run holds a sending pair', () => {
    expect(openEmployeesOrUnknown([{ employee_id: 'a', notification_id: 'other', state: 'sending' }], new Set())).toBeNull();
  });

  it('counts normally when the sending pair is this run\'s own row', () => {
    expect(openEmployeesOrUnknown(
      [
        { employee_id: 'a', notification_id: 'mine', state: 'sending' },
        { employee_id: 'b', notification_id: null, state: 'gave_up' },
      ],
      new Set(['mine']),
    )).toBe(1);
  });
});

describe('pushResultToChannel', () => {
  const base = { sent: 0, targets: 1, uncertain: 0, lookupFailed: false, deferred: false };
  it('maps each push result', () => {
    expect(pushResultToChannel({ ...base, sent: 1, uncertain: 1 })).toBe('sent');
    expect(pushResultToChannel({ ...base, targets: 0, lookupFailed: true })).toBe('failed');
    expect(pushResultToChannel({ ...base, deferred: true })).toBe('deferred');
    // A device can have got it: uncertain wins over an untried device.
    expect(pushResultToChannel({ ...base, uncertain: 1, deferred: true })).toBe('uncertain');
    expect(pushResultToChannel({ ...base, targets: 0 })).toBe('unavailable');
    expect(pushResultToChannel({ ...base, uncertain: 1 })).toBe('uncertain');
    expect(pushResultToChannel(base)).toBe('failed');
  });

  it('reads an old result shape with no new fields', () => {
    expect(pushResultToChannel({ sent: 0, targets: 0 })).toBe('unavailable');
    expect(pushResultToChannel({ sent: 0, targets: 2 })).toBe('failed');
  });
});

describe('notifyHttpStatus', () => {
  it('answers 502 when an employee was not reached', () => {
    expect(notifyHttpStatus({ ...nothingToSend(0), nothingToSend: undefined, failed: 1 })).toBe(502);
  });
  it('answers 409 for nothingToSend with open or unknown changes, so an old client does not say "notified"', () => {
    expect(notifyHttpStatus(nothingToSend(2))).toBe(409);
    expect(notifyHttpStatus(nothingToSend(null))).toBe(409);
  });
  it('answers 200 for nothingToSend with no open change', () => {
    expect(notifyHttpStatus(nothingToSend(0))).toBe(200);
  });
});

describe('publicationMatchesWeek', () => {
  it('accepts the publication of the requested week', () => {
    expect(publicationMatchesWeek({ week_start_date: '2030-01-07', week_end_date: '2030-01-13' }, '2030-01-07')).toBe(true);
  });
  it('rejects another week and a missing row', () => {
    expect(publicationMatchesWeek({ week_start_date: '2030-01-14', week_end_date: '2030-01-20' }, '2030-01-07')).toBe(false);
    expect(publicationMatchesWeek(null, '2030-01-07')).toBe(false);
  });
});

describe('countOpenEmployees', () => {
  it('counts distinct employees, leaves out pairs that another run sends, and the rows of this run', () => {
    const rows = [
      { employee_id: 'a', notification_id: 'n1', state: 'gave_up' },
      { employee_id: 'a', notification_id: 'n2', state: 'in_doubt' },
      { employee_id: 'b', notification_id: 'n3', state: 'sending' },
      { employee_id: 'c', notification_id: 'n4', state: 'failed' },
      { employee_id: 'd', notification_id: null, state: 'pending' },
    ];
    expect(countOpenEmployees(rows, new Set(['n4']))).toBe(2);
  });
});

describe('emailResultToChannel', () => {
  it('maps an accepted send to sent', () => {
    expect(emailResultToChannel({ ok: true, status: 200 })).toBe('sent');
  });
  it('maps a budget stop before the request to deferred', () => {
    expect(emailResultToChannel({ ok: false, status: 0, error: 'send budget exhausted' })).toBe('deferred');
  });
  it('maps no answer, a 5xx and a 409 (the first request of the key is in progress) to uncertain', () => {
    expect(emailResultToChannel({ ok: false, status: 0, error: 'timeout' })).toBe('uncertain');
    expect(emailResultToChannel({ ok: false, status: 502 })).toBe('uncertain');
    expect(emailResultToChannel({ ok: false, status: 409 })).toBe('uncertain');
  });
  it('maps another 4xx to failed', () => {
    expect(emailResultToChannel({ ok: false, status: 422 })).toBe('failed');
    expect(emailResultToChannel({ ok: false, status: 403 })).toBe('failed');
  });
});

describe('deliverClaimed mark fence', () => {
  it('passes the attempt of the claim to every mark', async () => {
    const deps = makeDeps();
    await deliverClaimed([{ notification_id: 'n9', employee_id: ANA, change_log_ids: ['c-ana'], reclaimed: true, attempt: 3 }], deps);
    expect(deps.mark).toHaveBeenCalledWith('n9', 'sent', ['email', 'push'], null, false, 3);
  });
});

describe('claimScope', () => {
  const pub = { week_start_date: '2030-01-07', week_end_date: '2030-01-13' };
  it("ends the scope at the publication's week_end_date", () => {
    expect(claimScope(pub, '2030-01-07')).toEqual({ from: '2030-01-07', to: '2030-01-13' });
  });
  it('refuses a publication of another week, and a missing one', () => {
    expect(claimScope(pub, '2030-01-14')).toBeNull();
    expect(claimScope(null, '2030-01-07')).toBeNull();
  });
});
