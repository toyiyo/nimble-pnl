import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { User } from '@supabase/supabase-js';
import React from 'react';

import { buildExclusionRows, useTipSplits } from '@/hooks/useTipSplits';
import { supabase } from '@/integrations/supabase/client';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: vi.fn(),
    auth: { getUser: vi.fn() },
  },
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

describe('buildExclusionRows', () => {
  it('trims each reason and keeps one row per employee', () => {
    const rows = buildExclusionRows('split-1', 'rest-1', [
      { employee_id: 'e1', reason: '  Trainee shift  ' },
      { employee_id: 'e1', reason: 'Trainee shift, not tipped' },
      { employee_id: 'e2', reason: 'Left early, tips settled in cash' },
    ]);

    expect(rows).toEqual([
      { tip_split_id: 'split-1', restaurant_id: 'rest-1', employee_id: 'e1', reason: 'Trainee shift, not tipped' },
      { tip_split_id: 'split-1', restaurant_id: 'rest-1', employee_id: 'e2', reason: 'Left early, tips settled in cash' },
    ]);
  });

  it('rejects a blank reason', () => {
    expect(() => buildExclusionRows('split-1', 'rest-1', [{ employee_id: 'e1', reason: '   ' }])).toThrow(
      /needs a reason/,
    );
  });

  it('does not send excluded_by, so the server sets it', () => {
    const [row] = buildExclusionRows('split-1', 'rest-1', [{ employee_id: 'e1', reason: 'x' }]);
    expect(row).not.toHaveProperty('excluded_by');
  });
});

/** A fake client that records the calls per table. */
function fakeClient(existingSplitId: string | null) {
  const calls: Array<{ table: string; op: string; arg?: unknown }> = [];
  vi.mocked(supabase.from).mockImplementation(((table: string) => {
    const builder: Record<string, unknown> = {};
    const chain = () => builder;
    builder.select = vi.fn(chain);
    builder.eq = vi.fn(chain);
    builder.order = vi.fn(chain);
    builder.limit = vi.fn(chain);
    builder.lte = vi.fn(chain);
    builder.gte = vi.fn(chain);
    builder.single = vi.fn(async () => {
      if (table === 'tip_splits' && calls.at(-1)?.op === 'select-existing') {
        return { data: existingSplitId ? { id: existingSplitId } : null, error: null };
      }
      return { data: { id: existingSplitId ?? 'split-new' }, error: null };
    });
    builder.update = vi.fn((arg) => {
      calls.push({ table, op: 'update', arg });
      return builder;
    });
    builder.insert = vi.fn((arg) => {
      calls.push({ table, op: 'insert', arg });
      return table === 'tip_splits' ? builder : Promise.resolve({ error: null });
    });
    builder.delete = vi.fn(() => {
      calls.push({ table, op: 'delete' });
      return { eq: vi.fn(async () => ({ error: null })) };
    });
    builder.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
    if (table === 'tip_splits') {
      const select = builder.select as ReturnType<typeof vi.fn>;
      select.mockImplementation((cols?: string) => {
        if (cols === 'id') calls.push({ table, op: 'select-existing' });
        return builder;
      });
    }
    return builder;
  }) as unknown as typeof supabase.from);
  return calls;
}

describe('useTipSplits - saveTipSplit exclusions', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, enabled: false }, mutations: { retry: false } },
    });
    vi.clearAllMocks();
    vi.mocked(supabase.auth.getUser).mockResolvedValue({
      data: { user: { id: 'user-123' } as User },
      error: null,
    });
  });

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );

  const baseInput = {
    split_date: '2026-12-02',
    total_amount: 10000,
    share_method: 'hours' as const,
    tip_source: 'manual' as const,
    shares: [{ employeeId: 'e1', name: 'A', amountCents: 10000, hours: 5 }],
    status: 'approved' as const,
  };

  it.each([
    ['a new split', null],
    ['an existing split', 'split-old'],
  ])('replaces the exclusions on %s', async (_label, existingId) => {
    const calls = fakeClient(existingId);
    const { result } = renderHook(() => useTipSplits('rest-1'), { wrapper });

    result.current.saveTipSplit({
      ...baseInput,
      exclusions: [{ employee_id: 'e2', reason: 'Trainee shift' }],
    });

    await waitFor(() => {
      expect(calls.some((c) => c.table === 'tip_split_exclusions' && c.op === 'insert')).toBe(true);
    });
    const exclusionCalls = calls.filter((c) => c.table === 'tip_split_exclusions');
    expect(exclusionCalls.map((c) => c.op)).toEqual(['delete', 'insert']);
    expect(exclusionCalls[1].arg).toEqual([
      { tip_split_id: existingId ?? 'split-new', restaurant_id: 'rest-1', employee_id: 'e2', reason: 'Trainee shift' },
    ]);
  });

  it('keeps the saved exclusions when the input has none', async () => {
    const calls = fakeClient('split-old');
    const { result } = renderHook(() => useTipSplits('rest-1'), { wrapper });

    result.current.saveTipSplit(baseInput);

    await waitFor(() => {
      expect(calls.some((c) => c.table === 'tip_split_items' && c.op === 'insert')).toBe(true);
    });
    await waitFor(() => expect(result.current.isSaving).toBe(false));
    expect(calls.filter((c) => c.table === 'tip_split_exclusions')).toEqual([]);
  });

  it('marks the exclusions and the previous split as stale after a save', async () => {
    fakeClient('split-old');
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useTipSplits('rest-1'), { wrapper });

    result.current.saveTipSplit({ ...baseInput, exclusions: [] });

    await waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['tip-split-exclusions'] }));
    expect(spy).toHaveBeenCalledWith({ queryKey: ['tip-split-previous-participants'] });
  });
});
