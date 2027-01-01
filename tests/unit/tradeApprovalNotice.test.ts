import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  approvalDeps,
  approvalEmailCounts,
  claimApproval,
  findApprovalChange,
  type ApprovalClient,
} from '../../supabase/functions/_shared/tradeApprovalNotice';
import {
  deliverClaimed,
  NO_CHANNEL_ERROR,
  type ClaimedNotification,
  type DeliverDeps,
} from '../../supabase/functions/_shared/scheduleNotificationDelivery';

const TRADE = {
  restaurant_id: 'r-1',
  offered_shift_id: 's-1',
  offered_by_employee_id: 'ana',
  accepted_by_employee_id: 'ben',
  status: 'approved',
  reviewed_at: '2030-01-01T10:00:00.123456+00:00',
};
const CHANGE = 'c-1';

function fakeClient(opts: {
  rows?: { id: string }[];
  lookupError?: string;
  claims?: ClaimedNotification[];
  claimError?: string;
} = {}) {
  const filters: [string, unknown][] = [];
  const rpc = vi.fn(async () => ({
    data: opts.claims ?? [],
    error: opts.claimError ? { message: opts.claimError } : null,
  }));
  const lookup = {
    eq(column: string, value: unknown) {
      filters.push([column, value]);
      return lookup;
    },
    limit: async () => ({
      data: opts.lookupError ? null : opts.rows ?? [{ id: CHANGE }],
      error: opts.lookupError ? { message: opts.lookupError } : null,
    }),
  };
  const client = { rpc, from: () => ({ select: () => lookup }) } as unknown as ApprovalClient;
  return { client, rpc, filters };
}

const claim = (employee: string, ids = [CHANGE]): ClaimedNotification => ({
  notification_id: `n-${employee}`, employee_id: employee, change_log_ids: ids, reclaimed: false, attempt: 1,
});

afterEach(() => vi.restoreAllMocks());

describe('findApprovalChange', () => {
  it('matches the restaurant, the shift, and the exact instant with its microseconds', async () => {
    const { client, filters } = fakeClient();
    expect(await findApprovalChange(client, TRADE)).toBe(CHANGE);
    expect(Object.fromEntries(filters)).toEqual({
      restaurant_id: 'r-1', shift_id: 's-1', changed_at: '2030-01-01T10:00:00.123456+00:00',
      change_type: 'updated', tracked: true,
      // A forged trade row does not name the two employees of the change.
      'before_data->>employee_id': 'ana', 'after_data->>employee_id': 'ben',
    });
  });

  it.each([{ status: 'pending_approval' }, { offered_shift_id: null }, { reviewed_at: null }, { accepted_by_employee_id: null }])(
    'reads nothing for %o', async (over) => {
      const { client, filters } = fakeClient();
      expect(await findApprovalChange(client, { ...TRADE, ...over })).toBeNull();
      expect(filters).toHaveLength(0);
    });
});

describe('claimApproval', () => {
  it('claims only the change of this trade', async () => {
    const claims = [claim('ana'), claim('ben')];
    const { client, rpc } = fakeClient({ claims });
    expect(await claimApproval(client, TRADE)).toEqual({ changeLogId: CHANGE, claims });
    expect(rpc).toHaveBeenCalledWith('claim_schedule_notifications', {
      p_restaurant_id: 'r-1', p_from: null, p_to: null, p_source: 'shift_change',
      p_publication_id: null, p_change_log_id: CHANGE,
    });
  });

  it('gives an empty claim when another run has the change, so the caller sends nothing', async () => {
    const { client } = fakeClient({ claims: [] });
    expect(await claimApproval(client, TRADE)).toEqual({ changeLogId: CHANGE, claims: [] });
  });

  it('gives null for a draft shift, which has no change row', async () => {
    const { client, rpc } = fakeClient({ rows: [] });
    expect(await claimApproval(client, TRADE)).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([{ lookupError: 'boom' }, { claimError: 'boom' }])('gives null on %o, so the notice still goes out', async (opts) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await claimApproval(fakeClient(opts).client, TRADE)).toBeNull();
  });
});

describe('the delivery of an approval', () => {
  const shift = (employee_id: string) => ({
    employee_id, start_time: '2030-01-07T16:00:00Z', end_time: '2030-01-07T22:00:00Z', position: 'Server',
  });
  function setup(over: Partial<DeliverDeps> = {}) {
    const mark = vi.fn(async () => true);
    const base: DeliverDeps = {
      timeZone: 'America/Chicago',
      loadChanges: async (ids) => ids.map((id) => ({
        id, shift_id: `s-${id}`, change_type: 'updated', changed_at: TRADE.reviewed_at,
        before_data: shift('ana'), after_data: shift('ben'),
      })),
      loadEmployees: async () => [
        { id: 'ana', name: 'Ana', email: 'ana@example.com', user_id: null },
        { id: 'ben', name: 'Ben', email: null, user_id: 'u-ben' },
      ],
      sendEmail: vi.fn(async () => 'sent' as const),
      sendPush: vi.fn(async () => 'sent' as const),
      mark,
      intervalMs: 0,
      ...over,
    };
    const trade = {
      sendEmail: vi.fn(async () => 'sent' as const),
      sendPush: vi.fn(async () => 'sent' as const),
    };
    return { base, trade, mark };
  }
  const claims = [claim('ana'), claim('ben')];

  it('sends the trade text to both employees and marks each row sent', async () => {
    const { base, trade, mark } = setup();
    const outcomes = await deliverClaimed(claims, approvalDeps(base, trade, claims, CHANGE, true));
    expect(trade.sendEmail).toHaveBeenCalledTimes(1);
    expect(trade.sendPush).toHaveBeenCalledTimes(1);
    expect(base.sendEmail).not.toHaveBeenCalled();
    expect(mark.mock.calls).toEqual([
      ['n-ana', 'sent', ['email'], null, false, 1],
      ['n-ben', 'sent', ['push'], null, false, 1],
    ]);
    expect(approvalEmailCounts(outcomes, 1)).toEqual({ email_sent: 1, email_failed: 0 });
  });

  it('marks a rejected send as failed, so it stays on the pending list', async () => {
    const { base, trade, mark } = setup();
    trade.sendEmail.mockResolvedValue('failed' as never);
    const outcomes = await deliverClaimed([claims[0]], approvalDeps(base, trade, claims, CHANGE, true));
    expect(mark).toHaveBeenCalledWith('n-ana', 'failed', [], expect.any(String), false, 1);
    expect(approvalEmailCounts(outcomes, 1)).toEqual({ email_sent: 0, email_failed: 1 });
  });

  it('keeps the schedule text for a row that holds more changes', async () => {
    const { base, trade } = setup();
    const wide = [claim('ana', [CHANGE, 'c-2'])];
    await deliverClaimed(wide, approvalDeps(base, trade, wide, CHANGE, true));
    expect(base.sendEmail).toHaveBeenCalledTimes(1);
    expect(trade.sendEmail).not.toHaveBeenCalled();
  });

  it('counts an email with the schedule text and an email with the trade text', async () => {
    const { base, trade } = setup();
    const mixed = [claim('ana', [CHANGE, 'c-2']), claim('ben')];
    const tried = vi.fn();
    base.loadEmployees = async () => ['ana', 'ben'].map((id) => (
      { id, name: id, email: `${id}@example.com`, user_id: null }));
    await deliverClaimed(mixed, approvalDeps(base, trade, mixed, CHANGE, true, tried));
    expect(tried).toHaveBeenCalledTimes(2);
  });

  it('defers an employee that the one active channel cannot reach', async () => {
    const { base, trade, mark } = setup({ sendEmail: null });
    await deliverClaimed([claims[0]], approvalDeps(base, trade, claims, CHANGE, false));
    expect(mark).toHaveBeenCalledWith('n-ana', 'deferred', [], NO_CHANNEL_ERROR, false, 1);
    expect(trade.sendEmail).not.toHaveBeenCalled();
  });

  it('keeps "no channel" final when both channels are on', async () => {
    const { base, trade, mark } = setup({
      loadEmployees: async () => [{ id: 'ana', name: 'Ana', email: null, user_id: null }],
    });
    await deliverClaimed([claims[0]], approvalDeps(base, trade, claims, CHANGE, true));
    expect(mark).toHaveBeenCalledWith('n-ana', 'skipped', [], NO_CHANNEL_ERROR, false, 1);
  });

  it('keeps "no visible change" final when one channel is off', async () => {
    const { base, trade, mark } = setup({ sendEmail: null, loadChanges: async () => [] });
    await deliverClaimed([claims[0]], approvalDeps(base, trade, claims, CHANGE, false));
    expect(mark).toHaveBeenCalledWith('n-ana', 'skipped', [], 'no visible change', false, 1);
  });
});

describe('send-shift-trade-notification', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'supabase/functions/send-shift-trade-notification/index.ts'), 'utf8');

  it('refuses a false approval before it claims or sends', () => {
    const refusal = source.indexOf("action === 'approved' && trade.status !== 'approved'");
    expect(refusal).toBeGreaterThan(source.indexOf('if (!membership)'));
    expect(source.indexOf('await claimApproval(admin')).toBeGreaterThan(refusal);
  });

  it('uses the row id as the key of the email and the push', () => {
    expect(source).toContain('idempotencyKey: notificationId');
    expect(source).toContain('tag: `schedule-notification-${notificationId}`');
  });
});
