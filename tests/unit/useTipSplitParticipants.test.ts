import { createElement, type ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import {
  fetchPreviousSplitEmployeeIds,
  fetchSplitExclusions,
  useTipSplitParticipants,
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

/** A query builder for each table: the result of `from(table)`. */
function tableResults(results: Record<string, { data: unknown; error: unknown }>) {
  const calls: Array<[string, string, unknown[]]> = [];
  vi.mocked(supabase.from).mockImplementation(((table: string) => {
    const builder: Record<string, unknown> = {};
    for (const name of ['select', 'eq', 'lt', 'in', 'order', 'limit']) {
      builder[name] = vi.fn((...args: unknown[]) => {
        calls.push([table, name, args]);
        return builder;
      });
    }
    builder.then = (resolve: (v: unknown) => void) => resolve(results[table]);
    return builder;
  }) as unknown as typeof supabase.from);
  return calls;
}

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
}

describe('useTipSplitParticipants', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads nothing without a restaurant, a date and a split id', () => {
    tableResults({});
    const { result } = renderHook(() => useTipSplitParticipants(null, null, null), { wrapper: wrapper() });
    expect(supabase.from).not.toHaveBeenCalled();
    expect(result.current.previousSplitEmployeeIds).toBeNull();
    expect(result.current.savedExclusions).toEqual([]);
    expect(result.current.isExclusionsSuccess).toBe(false);
  });

  it('returns the previous team and the saved exclusions of the split', async () => {
    const calls = tableResults({
      tip_splits: { data: [{ id: 's0', items: [{ employee_id: 'a' }] }], error: null },
      tip_split_exclusions: { data: [{ employee_id: 'b', reason: 'Trainee' }], error: null },
    });
    const { result } = renderHook(() => useTipSplitParticipants('rest-1', '2026-12-08', 'split-1'), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.isExclusionsSuccess).toBe(true));
    await waitFor(() => expect(result.current.isPreviousLoading).toBe(false));
    expect(result.current.previousSplitEmployeeIds).toEqual(['a']);
    expect(result.current.savedExclusions).toEqual([{ employee_id: 'b', reason: 'Trainee' }]);
    expect(result.current.exclusionsError).toBeNull();
    expect(calls).toContainEqual(['tip_split_exclusions', 'eq', ['tip_split_id', 'split-1']]);
  });

  it('returns the exclusions error, and no success, when the read fails', async () => {
    tableResults({
      tip_splits: { data: [], error: null },
      tip_split_exclusions: { data: null, error: { message: 'boom' } },
    });
    const { result } = renderHook(() => useTipSplitParticipants('rest-1', '2026-12-08', 'split-1'), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.exclusionsError).toEqual({ message: 'boom' }));
    expect(result.current.isExclusionsSuccess).toBe(false);
    expect(result.current.savedExclusions).toEqual([]);
  });

  it('reads the exclusions of the new split when the split id changes', async () => {
    const calls = tableResults({
      tip_splits: { data: [], error: null },
      tip_split_exclusions: { data: [], error: null },
    });
    const { result, rerender } = renderHook(
      ({ splitId }: { splitId: string }) => useTipSplitParticipants('rest-1', '2026-12-08', splitId),
      { wrapper: wrapper(), initialProps: { splitId: 'split-1' } },
    );
    await waitFor(() => expect(result.current.isExclusionsSuccess).toBe(true));
    rerender({ splitId: 'split-2' });
    await waitFor(() =>
      expect(calls).toContainEqual(['tip_split_exclusions', 'eq', ['tip_split_id', 'split-2']]),
    );
  });
});
