import { describe, it, expect, vi } from 'vitest';
import { categorizeBankTransactions, describeSkipped, fetchInChunks } from '../../supabase/functions/_shared/accounting/bankCategorize';

const ok = (n: number, extra: Record<string, unknown> = {}) => ({
  data: { success: true, categorized_count: n, reclassified_count: 0, unchanged_count: 0, skipped: [], ...extra },
  error: null,
});
const ids = (n: number) => Array.from({ length: n }, (_, i) => `txn-${i}`);

describe('categorizeBankTransactions', () => {
  it('calls the same SQL function as the Banking page', async () => {
    const rpc = vi.fn().mockResolvedValueOnce(ok(2)).mockResolvedValueOnce({ data: 5, error: null });
    const result = await categorizeBankTransactions({ rpc }, 'rest-1', ['a', 'b'], 'cat-1', 'connector');

    expect(rpc).toHaveBeenNthCalledWith(1, 'bulk_categorize_bank_transactions', {
      p_transaction_ids: ['a', 'b'],
      p_category_id: 'cat-1',
      p_restaurant_id: 'rest-1',
      p_skip_rebuild: true,
      p_source: 'connector',
    });
    expect(rpc).toHaveBeenNthCalledWith(2, 'rebuild_account_balances', { p_restaurant_id: 'rest-1' });
    expect(result).toEqual({ changed: 2, unchanged: 0, skipped: [] });
  });

  it('sends a maximum of 500 ids in each call and deletes duplicates', async () => {
    const rpc = vi.fn().mockImplementation((name: string, args: { p_transaction_ids: string[] }) =>
      Promise.resolve(name === 'rebuild_account_balances' ? { data: 1, error: null } : ok(args.p_transaction_ids.length)));
    const result = await categorizeBankTransactions({ rpc }, 'r', [...ids(600), 'txn-0'], 'c', 'ai');

    const sizes = rpc.mock.calls.filter(([n]) => n === 'bulk_categorize_bank_transactions').map(([, a]) => a.p_transaction_ids.length);
    expect(sizes).toEqual([500, 100]);
    expect(result.changed).toBe(600);
  });

  it('returns the skipped lines and does not rebuild when nothing changed', async () => {
    const skipped = [{ id: 'a', reason: 'closed_period' }];
    const rpc = vi.fn().mockResolvedValueOnce(ok(0, { skipped }));
    const result = await categorizeBankTransactions({ rpc }, 'r', ['a'], 'c', 'ai');
    expect(result).toEqual({ changed: 0, unchanged: 0, skipped });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('says how many lines changed when a later call fails', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce(ok(500))
      .mockResolvedValueOnce({ data: null, error: { message: 'timeout' } })
      .mockResolvedValueOnce({ data: 1, error: null });
    await expect(categorizeBankTransactions({ rpc }, 'r', ids(600), 'c', 'ai')).rejects.toThrow(
      'Categorized 500 transactions, then failed: timeout');
    expect(rpc).toHaveBeenLastCalledWith('rebuild_account_balances', { p_restaurant_id: 'r' });
  });
});

describe('describeSkipped', () => {
  it('groups the reasons, and hides an unknown database text', () => {
    expect(describeSkipped([
      { id: 'a', reason: 'closed_period' }, { id: 'b', reason: 'closed_period' },
      { id: 'c', reason: 'reconciled' }, { id: 'd', reason: 'duplicate key value' },
    ])).toBe('2 in a closed month, 1 reconciled, 1 not possible to post');
  });
});

describe('fetchInChunks', () => {
  it('keeps each request short, and joins the rows', async () => {
    const fetchChunk = vi.fn((chunk: string[]) => Promise.resolve({ data: chunk.map((id) => ({ id })), error: null }));
    const rows = await fetchInChunks([...ids(560), 'txn-0'], fetchChunk);
    expect(rows).toHaveLength(560);
    expect(Math.max(...fetchChunk.mock.calls.map(([chunk]) => chunk.length))).toBeLessThanOrEqual(150);
  });

  it('raises the database error', async () => {
    await expect(fetchInChunks(['a'], () => Promise.resolve({ data: null, error: { message: 'no access' } })))
      .rejects.toThrow('no access');
  });
});
