import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  transactionStamps,
  decideAccountAction,
  resultForNeedsReauth,
  resultForSubscribing,
  resultForRefresh,
  resultForFetchFailed,
  shouldStampLastSyncAt,
  computeDataCurrentThrough,
} from '../../supabase/functions/_shared/bankSyncAccountDecision';

// Plan RED case 1: account.status !== 'active' -> needs_reauth, no fetch, no last_sync_at.
describe('decideAccountAction', () => {
  it('returns needs_reauth when the Stripe account status is not active, regardless of subscription state', () => {
    expect(
      decideAccountAction({ accountStatus: 'inactive', hasTransactionsSub: true }),
    ).toEqual({ kind: 'needs_reauth' });
    expect(
      decideAccountAction({ accountStatus: 'inactive', hasTransactionsSub: false }),
    ).toEqual({ kind: 'needs_reauth' });
  });

  it('returns subscribe for an active account not yet subscribed to transactions', () => {
    expect(
      decideAccountAction({ accountStatus: 'active', hasTransactionsSub: false }),
    ).toEqual({ kind: 'subscribe' });
  });

  it('returns refresh_and_fetch for an active, already-subscribed account', () => {
    expect(
      decideAccountAction({ accountStatus: 'active', hasTransactionsSub: true }),
    ).toEqual({ kind: 'refresh_and_fetch' });
  });
});

describe('resultForNeedsReauth', () => {
  it('reports synced 0 and status needs_reauth — no fetch happened', () => {
    expect(resultForNeedsReauth('fca_123')).toEqual({
      accountId: 'fca_123',
      synced: 0,
      status: 'needs_reauth',
    });
  });
});

describe('resultForSubscribing', () => {
  it('reports synced 0 and status subscribing', () => {
    expect(resultForSubscribing('fca_456')).toEqual({
      accountId: 'fca_456',
      synced: 0,
      status: 'subscribing',
    });
  });
});

// Plan RED case 2: transaction_refresh.status === 'failed' -> error result,
// last_sync_at untouched, sync_error set.
describe('resultForRefresh', () => {
  it('reports a refresh_failed error result when Stripe reports the refresh failed, ignoring any synced count', () => {
    const result = resultForRefresh('fca_789', 'failed', 0);
    expect(result.status).toBe('refresh_failed');
    expect(result.synced).toBe(0);
    expect(result.error).toBeTruthy();
  });

  it('reports the real synced count with status ok when the refresh succeeded', () => {
    expect(resultForRefresh('fca_789', 'succeeded', 42)).toEqual({
      accountId: 'fca_789',
      synced: 42,
      status: 'ok',
    });
  });

  it('reports ok when Stripe omits transaction_refresh.status entirely (no refresh was attempted, e.g. first subscribe cycle)', () => {
    expect(resultForRefresh('fca_789', undefined, 5)).toEqual({
      accountId: 'fca_789',
      synced: 5,
      status: 'ok',
    });
  });
});

// Plan RED case 3: a mix of one unsubscribed and two subscribed accounts
// returns real counts for the two subscribed ones instead of the bank-wide
// needsSubscriptionSetup early return discarding them.
describe('mixed-subscription account set (design §5b)', () => {
  it('produces per-account results that preserve the real counts of subscribed siblings alongside a cold account', () => {
    const results = [
      resultForRefresh('fca_warm_1', 'succeeded', 42),
      resultForSubscribing('fca_cold'),
      resultForRefresh('fca_warm_2', 'succeeded', 7),
    ];

    expect(results).toEqual([
      { accountId: 'fca_warm_1', synced: 42, status: 'ok' },
      { accountId: 'fca_cold', synced: 0, status: 'subscribing' },
      { accountId: 'fca_warm_2', synced: 7, status: 'ok' },
    ]);

    const totalSynced = results.reduce((sum, r) => sum + r.synced, 0);
    expect(totalSynced).toBe(49);
  });
});

describe('transactionStamps', () => {
  const ok = { accountId: 'a', synced: 0, status: 'ok' as const };
  const refresh = (time: string, status = 'succeeded') => ({ status, last_attempted_at: Date.parse(time) / 1000 });
  const EARLY = '2026-03-05T10:00:00.000Z';
  const LATE = '2026-03-05T10:50:00.000Z';
  const START = '2026-03-05T11:00:00.000Z';
  const stamps = (o: Partial<Parameters<typeof transactionStamps>[0]> = {}) =>
    transactionStamps({ results: [ok], refreshes: [refresh(EARLY)], insertFailed: false, deferredCount: 0, startedAt: START, ...o });

  it('gives the start of the run, and the time of the oldest refresh', () => {
    expect(stamps()).toEqual({ transactions_stored_at: START, transactions_synced_at: EARLY });
    expect(stamps({ results: [ok, ok], refreshes: [refresh(LATE), refresh(EARLY)] }).transactions_synced_at).toBe(EARLY);
  });

  it.each([
    ['pending', refresh(LATE, 'pending')],
    ['failed', refresh(LATE, 'failed')],
    ['missing', null],
  ])('gives only the start of the run when the refresh is %s', (_name, value) => {
    expect(stamps({ refreshes: [value] })).toEqual({ transactions_stored_at: START });
  });

  it.each([
    ['one account failed', { results: [ok, { ...ok, status: 'refresh_failed' as const }] }],
    ['one account needs a new sign-in', { results: [ok, { ...ok, status: 'needs_reauth' as const }] }],
    ['the bank has no account', { results: [], refreshes: [] }],
    ['an insert failed', { insertFailed: true }],
    ['one re-key waits for the next run', { deferredCount: 1 }],
  ])('gives no time when %s', (_name, o) => {
    expect(stamps(o)).toEqual({});
  });

  const read = (name: string) => readFileSync(resolve(__dirname, `../../supabase/functions/${name}/index.ts`), 'utf8');

  // Two runs of one bank can overlap, so the end of a run is no proof.
  it('uses a time from before the first list call', () => {
    const source = read('stripe-sync-transactions');
    const start = source.indexOf('const startedAt = new Date().toISOString()');
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(source.indexOf('transactions.list('));
  });

  it('is the only source of the two times', () => {
    expect(read('stripe-sync-transactions')).toContain('Object.assign(bankUpdate, transactionStamps({');
    expect(read('stripe-refresh-balance')).not.toMatch(/transactions_(synced|stored)_at/);
  });
});

describe('shouldStampLastSyncAt', () => {
  it('is true when at least one account completed a successful refresh+fetch', () => {
    expect(
      shouldStampLastSyncAt([
        { accountId: 'a', synced: 0, status: 'subscribing' },
        { accountId: 'b', synced: 3, status: 'ok' },
      ]),
    ).toBe(true);
  });

  it('is false when every account needs reauth', () => {
    expect(
      shouldStampLastSyncAt([
        { accountId: 'a', synced: 0, status: 'needs_reauth' },
        { accountId: 'b', synced: 0, status: 'needs_reauth' },
      ]),
    ).toBe(false);
  });

  it('is false when the only refresh attempted failed', () => {
    expect(
      shouldStampLastSyncAt([
        { accountId: 'a', synced: 0, status: 'refresh_failed', error: 'boom' },
      ]),
    ).toBe(false);
  });

  it('is false when every account is still subscribing (no fetch has happened yet)', () => {
    expect(
      shouldStampLastSyncAt([{ accountId: 'a', synced: 0, status: 'subscribing' }]),
    ).toBe(false);
  });
});

// Plan RED case 4: a successful run sets data_current_through to
// MAX(transaction_date).
describe('computeDataCurrentThrough', () => {
  it('returns the latest transaction_date as an ISO string', () => {
    expect(
      computeDataCurrentThrough([
        '2026-07-10T12:00:00.000Z',
        '2026-07-22T08:30:00.000Z',
        '2026-07-15T00:00:00.000Z',
      ]),
    ).toBe('2026-07-22T08:30:00.000Z');
  });

  it('returns null when there are no rows for the bank — never invents a date', () => {
    expect(computeDataCurrentThrough([])).toBeNull();
  });

  it('ignores null/undefined entries when computing the max', () => {
    expect(
      computeDataCurrentThrough([null, '2026-07-01T00:00:00.000Z', undefined]),
    ).toBe('2026-07-01T00:00:00.000Z');
  });
});

describe('resultForFetchFailed', () => {
  it('reports refresh_failed with synced 0 and an error message', () => {
    const result = resultForFetchFailed('fca_789');
    expect(result.accountId).toBe('fca_789');
    expect(result.status).toBe('refresh_failed');
    expect(result.synced).toBe(0);
    expect(result.error).toBe('Transaction fetch failed for account fca_789');
  });

  it('does not stamp last_sync_at', () => {
    expect(shouldStampLastSyncAt([resultForFetchFailed('fca_789')])).toBe(false);
  });
});
