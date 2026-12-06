import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  fetchPreviousSplitEmployeeIds,
  fetchSplitExclusions,
} from '@/hooks/useTipSplitParticipants';
import { supabase } from '@/integrations/supabase/client';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: vi.fn() },
}));

function queryResult(result: { data: unknown; error: unknown }) {
  const calls: Array<[string, unknown[]]> = [];
  const builder: Record<string, unknown> = {};
  for (const name of ['select', 'eq', 'lt', 'in', 'order', 'limit']) {
    builder[name] = vi.fn((...args: unknown[]) => {
      calls.push([name, args]);
      return builder;
    });
  }
  builder.then = (resolve: (v: unknown) => void) => resolve(result);
  vi.mocked(supabase.from).mockReturnValue(builder as unknown as ReturnType<typeof supabase.from>);
  return calls;
}

describe('fetchPreviousSplitEmployeeIds', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns the employee ids of the latest split before the date', async () => {
    const calls = queryResult({
      data: [{ id: 's1', items: [{ employee_id: 'a' }, { employee_id: 'b' }] }],
      error: null,
    });

    await expect(fetchPreviousSplitEmployeeIds('rest-1', '2026-12-02')).resolves.toEqual(['a', 'b']);
    expect(supabase.from).toHaveBeenCalledWith('tip_splits');
    expect(calls).toContainEqual(['eq', ['restaurant_id', 'rest-1']]);
    expect(calls).toContainEqual(['lt', ['split_date', '2026-12-02']]);
    expect(calls).toContainEqual(['order', ['split_date', { ascending: false }]]);
    expect(calls).toContainEqual(['limit', [1]]);
  });

  it('returns null when there is no earlier split', async () => {
    queryResult({ data: [], error: null });
    await expect(fetchPreviousSplitEmployeeIds('rest-1', '2026-12-02')).resolves.toBeNull();
  });

  it('throws the query error', async () => {
    queryResult({ data: null, error: { message: 'boom' } });
    await expect(fetchPreviousSplitEmployeeIds('rest-1', '2026-12-02')).rejects.toEqual({ message: 'boom' });
  });
});

describe('fetchSplitExclusions', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads the exclusions of one split', async () => {
    const calls = queryResult({ data: [{ employee_id: 'a', reason: 'Trainee' }], error: null });

    await expect(fetchSplitExclusions('split-1')).resolves.toEqual([{ employee_id: 'a', reason: 'Trainee' }]);
    expect(supabase.from).toHaveBeenCalledWith('tip_split_exclusions');
    expect(calls).toContainEqual(['eq', ['tip_split_id', 'split-1']]);
  });
});
