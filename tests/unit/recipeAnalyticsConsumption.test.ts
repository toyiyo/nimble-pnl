import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import { getConsumptionTrends } from '@/services/recipeAnalytics.service';

type QueryResult = { data: unknown; error: { message: string } | null };

/** A fake client for the chain from().select().eq().eq().gte().order(). */
function makeClient(result: QueryResult) {
  const calls = {
    from: vi.fn<(table: string) => void>(),
    eq: vi.fn<(column: string, value: unknown) => void>(),
    gte: vi.fn<(column: string, value: unknown) => void>(),
    order: vi.fn<(column: string, options: unknown) => void>(),
  };
  const chain = {
    select: () => chain,
    eq: (column: string, value: unknown) => {
      calls.eq(column, value);
      return chain;
    },
    gte: (column: string, value: unknown) => {
      calls.gte(column, value);
      return chain;
    },
    order: (column: string, options: unknown) => {
      calls.order(column, options);
      return Promise.resolve(result);
    },
  };
  const client = {
    from: (table: string) => {
      calls.from(table);
      return chain;
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}

describe('getConsumptionTrends', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-10T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('maps each usage transaction to a trend row with positive amounts', async () => {
    const { client, calls } = makeClient({
      data: [
        { created_at: '2026-03-05T23:30:00+00:00', quantity: -2.5, total_cost: -10, product: { name: 'Tomato' } },
        { created_at: '2026-03-06T01:00:00Z', quantity: -1, total_cost: null, product: null },
      ],
      error: null,
    });

    const trends = await getConsumptionTrends(client, 'rest-1', 7);

    expect(trends).toEqual([
      { ingredient_name: 'Tomato', date: '2026-03-05', quantity_used: 2.5, cost: 10 },
      { ingredient_name: 'Unknown', date: '2026-03-06', quantity_used: 1, cost: 0 },
    ]);
    expect(calls.from).toHaveBeenCalledWith('inventory_transactions');
    expect(calls.eq).toHaveBeenCalledWith('restaurant_id', 'rest-1');
    expect(calls.eq).toHaveBeenCalledWith('transaction_type', 'usage');
    expect(calls.gte).toHaveBeenCalledWith('created_at', '2026-03-03T12:00:00.000Z');
    expect(calls.order).toHaveBeenCalledWith('created_at', { ascending: true });
  });

  it('returns an empty list when the query returns no rows', async () => {
    const { client } = makeClient({ data: null, error: null });

    await expect(getConsumptionTrends(client, 'rest-1')).resolves.toEqual([]);
  });

  it('throws when the query fails', async () => {
    const { client } = makeClient({ data: null, error: { message: 'permission denied' } });

    await expect(getConsumptionTrends(client, 'rest-1')).rejects.toThrow(
      'Failed to fetch consumption data: permission denied',
    );
  });
});
