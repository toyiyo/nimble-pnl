import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import { getConsumptionTrends } from '@/services/recipeAnalytics.service';
import { filterValue, makeLaborStubClient, type StubClient } from './helpers/laborStubClient';

/** The service takes a SupabaseClient. The stub implements only the chain that the query uses. */
function asSupabase(client: StubClient): SupabaseClient {
  return client as unknown as SupabaseClient;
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
    const client = makeLaborStubClient({
      inventory_transactions: [
        {
          restaurant_id: 'rest-1',
          transaction_type: 'usage',
          created_at: '2026-03-05T23:30:00+00:00',
          quantity: -2.5,
          total_cost: -10,
          product: { name: 'Tomato' },
        },
        {
          restaurant_id: 'rest-1',
          transaction_type: 'usage',
          created_at: '2026-03-06T01:00:00Z',
          quantity: -1,
          total_cost: null,
          product: null,
        },
      ],
    });

    const trends = await getConsumptionTrends(asSupabase(client), 'rest-1', 7);

    expect(trends).toEqual([
      { ingredient_name: 'Tomato', date: '2026-03-05', quantity_used: 2.5, cost: 10 },
      { ingredient_name: 'Unknown', date: '2026-03-06', quantity_used: 1, cost: 0 },
    ]);
    expect(client.records.map((r) => r.table)).toEqual(['inventory_transactions']);
    const [record] = client.recordsFor('inventory_transactions');
    expect(filterValue(record, 'eq', 'restaurant_id')).toBe('rest-1');
    expect(filterValue(record, 'eq', 'transaction_type')).toBe('usage');
    expect(filterValue(record, 'gte', 'created_at')).toBe('2026-03-03T12:00:00.000Z');
    expect(record.orders).toEqual([['created_at', { ascending: true }]]);
  });

  it('returns an empty list when the query returns no rows', async () => {
    const client = makeLaborStubClient({});

    await expect(getConsumptionTrends(asSupabase(client), 'rest-1')).resolves.toEqual([]);
  });

  it('throws when the query fails', async () => {
    const client = makeLaborStubClient({}, { errorFor: () => ({ message: 'permission denied' }) });

    await expect(getConsumptionTrends(asSupabase(client), 'rest-1')).rejects.toThrow(
      'Failed to fetch consumption data: permission denied',
    );
  });
});
