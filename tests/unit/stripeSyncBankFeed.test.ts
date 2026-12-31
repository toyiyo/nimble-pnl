import { readFileSync } from 'fs';
import { resolve } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BANK_FEED_BATCH_SIZE,
  VOID_REASON,
  isNewForUser,
  newRowFacts,
  sendBankFeedUpdates,
  storeSucceeded,
  syncMessage,
} from '../../supabase/functions/_shared/bankFeedUpdates';
import type { StripeTxn } from '../../supabase/functions/_shared/bankTransactionRekey';

const T0 = 1_772_700_000;
const txn = (id: string, o: Partial<StripeTxn> = {}): StripeTxn => ({
  id, account: 'fca_1', transacted_at: T0, amount: -1250, description: 'Acme Foods', status: 'posted',
  status_transitions: { posted_at: T0 + 60, void_at: null }, ...o,
});
const txns = (n: number) => Array.from({ length: n }, (_, i) => txn(`t${i}`));
const result = (o = {}) => ({
  data: { updated: 0, reposted: 0, excluded: 0, swapped: 0, review: 0, held: 0, remaining: [], ...o }, error: null,
});

describe('sendBankFeedUpdates', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('sends nothing for an empty list', async () => {
    const apply = vi.fn();
    expect(await sendBankFeedUpdates([], apply)).toEqual({ updated: 0, needsReview: 0, held: 0, failed: false });
    expect(apply).not.toHaveBeenCalled();
  });

  it('sends 200 at a time and adds the counts', async () => {
    const apply = vi.fn().mockResolvedValue(result({ updated: 3, reposted: 2, excluded: 1, swapped: 1, review: 4, held: 9 }));
    expect(await sendBankFeedUpdates(txns(201), apply)).toEqual({ updated: 14, needsReview: 8, held: 18, failed: false });
    expect(apply.mock.calls.map(([batch]) => batch.length)).toEqual([BANK_FEED_BATCH_SIZE, 1]);
  });

  it('counts correctly with a database from before the swap', async () => {
    const apply = vi.fn().mockResolvedValue(result({ updated: 3, swapped: undefined }));
    expect((await sendBankFeedUpdates(txns(1), apply)).updated).toBe(3);
  });

  it('sends the remaining transactions again', async () => {
    const apply = vi.fn()
      .mockResolvedValueOnce(result({ updated: 1, remaining: ['t1', 't2'] }))
      .mockResolvedValueOnce(result({ updated: 2 }));
    expect(await sendBankFeedUpdates(txns(3), apply)).toEqual({ updated: 3, needsReview: 0, held: 0, failed: false });
    expect(apply.mock.calls[1][0].map((t: StripeTxn) => t.id)).toEqual(['t1', 't2']);
  });

  it('stops when a batch makes no progress', async () => {
    const apply = vi.fn().mockResolvedValue(result({ remaining: ['t0', 't1'] }));
    expect((await sendBankFeedUpdates(txns(2), apply)).failed).toBe(true);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('reports a failed batch and continues with the next one', async () => {
    const apply = vi.fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'deadlock detected' } })
      .mockResolvedValueOnce(result({ updated: 1 }));
    expect(await sendBankFeedUpdates(txns(201), apply)).toEqual({ updated: 1, needsReview: 0, held: 0, failed: true });
  });
});

describe('newRowFacts', () => {
  it('reads posted_date from status_transitions and changes cents to dollars', () => {
    expect(newRowFacts(txn('a'))).toMatchObject({
      stripe_transaction_id: 'a', posted_date: new Date((T0 + 60) * 1000).toISOString(),
      transaction_date: new Date(T0 * 1000).toISOString(), amount: -12.5, status: 'posted', excluded_reason: null,
    });
  });
  it('excludes a canceled transaction', () => {
    expect(newRowFacts(txn('a', { status: 'void' })).excluded_reason).toBe(VOID_REASON);
  });
  it('uses the same reason as the database', () => {
    const sql = readFileSync(resolve(__dirname, '../../supabase/migrations/20261228030000_bank_feed_follow.sql'), 'utf-8');
    expect(sql).toContain(`SELECT '${VOID_REASON}'::text`);
  });
});

describe('isNewForUser', () => {
  it('does not count a canceled transaction', () => {
    expect(isNewForUser(txn('a'))).toBe(true);
    expect(isNewForUser(txn('a', { status: 'void' }))).toBe(false);
  });
});

describe('syncMessage', () => {
  const none = { synced: 0, feed: { updated: 0, needsReview: 0, held: 0, failed: false }, subscribing: false, needsReauth: false, stored: true };
  it('explains a run with no change', () => {
    expect(syncMessage({ ...none, subscribing: true, needsReauth: true })).toContain('Transaction sync initiated');
    expect(syncMessage({ ...none, needsReauth: true })).toContain('need to be reconnected');
    expect(syncMessage(none)).toBeUndefined();
  });
  it('gives no message when a transaction is new, changed or in review', () => {
    const busy = { ...none, subscribing: true, needsReauth: true };
    expect(syncMessage({ ...busy, synced: 1 })).toBeUndefined();
    expect(syncMessage({ ...busy, feed: { ...none.feed, updated: 1 } })).toBeUndefined();
    expect(syncMessage({ ...busy, feed: { ...none.feed, needsReview: 1 } })).toBeUndefined();
  });
  it('says first that some changes were not saved', () => {
    const failed = { ...none, subscribing: true, needsReauth: true, stored: false };
    expect(syncMessage(failed)).toContain('were not saved');
    expect(syncMessage({ ...failed, synced: 3 })).toContain('were not saved');
  });
});

describe('storeSucceeded', () => {
  const feed = { updated: 0, needsReview: 0, held: 0, failed: false };
  it('is true only when each step succeeded', () => {
    expect(storeSucceeded({ readOk: true, rekeyFailed: false, feed })).toBe(true);
    expect(storeSucceeded({ readOk: false, rekeyFailed: false, feed })).toBe(false);
    expect(storeSucceeded({ readOk: true, rekeyFailed: true, feed })).toBe(false);
    expect(storeSucceeded({ readOk: true, rekeyFailed: false, feed: { ...feed, failed: true } })).toBe(false);
  });
});
