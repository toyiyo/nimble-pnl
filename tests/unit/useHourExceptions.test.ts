import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

// ---- Mocks (hoisted) ----

type Result = { data: unknown; error: unknown };

// A chainable query builder. Each call is recorded. Awaiting the chain
// (or calling .single()) resolves with the next queued result.
const mockState = vi.hoisted(() => {
  const state = {
    calls: [] as Array<{ method: string; args: unknown[] }>,
    result: { data: [], error: null } as { data: unknown; error: unknown },
    // When not empty, each await takes the next result from this queue.
    queue: [] as Array<{ data: unknown; error: unknown }>,
  };
  return state;
});

const mockSupabase = vi.hoisted(() => {
  const makeBuilder = () => {
    const builder: Record<string, unknown> = {};
    const record =
      (method: string) =>
      (...args: unknown[]) => {
        mockState.calls.push({ method, args });
        return builder;
      };
    const next = () => mockState.queue.shift() ?? mockState.result;
    for (const method of ['select', 'insert', 'update', 'delete', 'eq', 'gte', 'lte', 'order', 'range']) {
      builder[method] = record(method);
    }
    builder.single = (...args: unknown[]) => {
      mockState.calls.push({ method: 'single', args });
      return Promise.resolve(next());
    };
    builder.then = (resolve: (r: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(next()).then(resolve, reject);
    return builder;
  };
  return {
    from: vi.fn((table: string) => {
      mockState.calls.push({ method: 'from', args: [table] });
      return makeBuilder();
    }),
  };
});

vi.mock('@/integrations/supabase/client', () => ({
  supabase: mockSupabase,
}));

const mockToast = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

// ---- Helpers ----

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: queryClient }, children);
  }
  return { Wrapper, queryClient, invalidateSpy };
}

function callsOf(method: string) {
  return mockState.calls.filter((c) => c.method === method).map((c) => c.args);
}

function setResult(result: Result) {
  mockState.result = result;
}

const restaurantId = 'r1';

const row = {
  id: 'ex1',
  restaurant_id: restaurantId,
  exception_date: '2026-12-24',
  kind: 'early_close',
  open_time: null,
  close_time: '15:00:00',
  label: 'Christmas Eve',
  created_by: 'u1',
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};

// ---- Import after mocks ----

import {
  HOUR_EXCEPTION_PAGE_SIZE,
  useHourExceptions,
  useHourExceptionMutations,
} from '@/hooks/useHourExceptions';
import { HOUR_EXCEPTION_DUPLICATE_ERROR, HOUR_EXCEPTION_GENERIC_ERROR } from '@/lib/hourExceptions';

describe('useHourExceptions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.calls = [];
    mockState.queue = [];
    setResult({ data: [row], error: null });
  });

  it('does not fetch without a restaurant', async () => {
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useHourExceptions(null), { wrapper: Wrapper });

    await new Promise((r) => setTimeout(r, 10));
    expect(mockSupabase.from).not.toHaveBeenCalled();
    expect(result.current.exceptions).toEqual([]);
  });

  it('selects explicit columns, filters by restaurant and orders by date', async () => {
    const { Wrapper, queryClient } = createWrapper();
    const { result } = renderHook(() => useHourExceptions(restaurantId), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(callsOf('from')).toEqual([['restaurant_hour_exceptions']]);
    const selectArg = callsOf('select')[0][0] as string;
    expect(selectArg).not.toContain('*');
    for (const col of ['id', 'exception_date', 'kind', 'open_time', 'close_time', 'label']) {
      expect(selectArg).toContain(col);
    }
    expect(callsOf('eq')).toEqual([['restaurant_id', restaurantId]]);
    expect(callsOf('gte')).toEqual([]);
    expect(callsOf('lte')).toEqual([]);
    expect(callsOf('order')[0][0]).toBe('exception_date');
    expect(callsOf('range')).toEqual([[0, HOUR_EXCEPTION_PAGE_SIZE - 1]]);
    expect(result.current.exceptions).toEqual([row]);
    expect(
      queryClient.getQueryData(['hour-exceptions', restaurantId, 'all', 'all']),
    ).toEqual([row]);
  });

  it('applies the date range filters and uses them in the key', async () => {
    const { Wrapper, queryClient } = createWrapper();
    const { result } = renderHook(
      () => useHourExceptions(restaurantId, '2026-12-21', '2026-12-27'),
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(callsOf('gte')).toEqual([['exception_date', '2026-12-21']]);
    expect(callsOf('lte')).toEqual([['exception_date', '2026-12-27']]);
    expect(
      queryClient.getQueryData(['hour-exceptions', restaurantId, '2026-12-21', '2026-12-27']),
    ).toEqual([row]);
  });

  it('reads the next page when a page is full', async () => {
    const fullPage = Array.from({ length: HOUR_EXCEPTION_PAGE_SIZE }, (_, i) => ({
      ...row,
      id: `past-${i}`,
      exception_date: '2020-01-01',
    }));
    const newest = { ...row, id: 'today' };
    mockState.queue = [
      { data: fullPage, error: null },
      { data: [newest], error: null },
    ];
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useHourExceptions(restaurantId), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(callsOf('range')).toEqual([
      [0, HOUR_EXCEPTION_PAGE_SIZE - 1],
      [HOUR_EXCEPTION_PAGE_SIZE, 2 * HOUR_EXCEPTION_PAGE_SIZE - 1],
    ]);
    expect(result.current.exceptions).toHaveLength(HOUR_EXCEPTION_PAGE_SIZE + 1);
    expect(result.current.exceptions.at(-1)).toEqual(newest);
  });

  it('returns the error when the query fails', async () => {
    setResult({ data: null, error: { message: 'boom', code: 'XX000' } });
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useHourExceptions(restaurantId), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.exceptions).toEqual([]);
  });
});

describe('useHourExceptionMutations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.calls = [];
    mockState.queue = [];
    setResult({ data: row, error: null });
  });

  it('create inserts the payload with the restaurant and no created_by', async () => {
    const { Wrapper, invalidateSpy } = createWrapper();
    const { result } = renderHook(() => useHourExceptionMutations(restaurantId), {
      wrapper: Wrapper,
    });

    await act(async () => {
      await result.current.create.mutateAsync({
        date: '2026-12-24',
        kind: 'early_close',
        time: '15:00',
        label: '  Christmas Eve ',
      });
    });

    expect(callsOf('from')).toEqual([['restaurant_hour_exceptions']]);
    const inserted = callsOf('insert')[0][0] as Record<string, unknown>;
    expect(inserted).toEqual({
      restaurant_id: restaurantId,
      exception_date: '2026-12-24',
      kind: 'early_close',
      open_time: null,
      close_time: '15:00',
      label: 'Christmas Eve',
    });
    expect(inserted).not.toHaveProperty('created_by');
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['hour-exceptions', restaurantId] });
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: expect.any(String) }));
    expect(mockToast).not.toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'destructive' }),
    );
  });

  it('update sends only the editable columns, scoped by id and restaurant', async () => {
    const { Wrapper, invalidateSpy } = createWrapper();
    const { result } = renderHook(() => useHourExceptionMutations(restaurantId), {
      wrapper: Wrapper,
    });

    await act(async () => {
      await result.current.update.mutateAsync({
        id: 'ex1',
        form: { date: '2026-12-24', kind: 'closed', time: '15:00', label: '' },
      });
    });

    expect(callsOf('update')[0][0]).toEqual({
      exception_date: '2026-12-24',
      kind: 'closed',
      open_time: null,
      close_time: null,
      label: null,
    });
    expect(callsOf('eq')).toEqual(
      expect.arrayContaining([
        ['id', 'ex1'],
        ['restaurant_id', restaurantId],
      ]),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['hour-exceptions', restaurantId] });
    expect(mockToast).toHaveBeenCalledTimes(1);
  });

  it('remove deletes by id and restaurant', async () => {
    setResult({ data: [{ id: 'ex1' }], error: null });
    const { Wrapper, invalidateSpy } = createWrapper();
    const { result } = renderHook(() => useHourExceptionMutations(restaurantId), {
      wrapper: Wrapper,
    });

    await act(async () => {
      await result.current.remove.mutateAsync('ex1');
    });

    expect(callsOf('delete')).toHaveLength(1);
    expect(callsOf('select')).toEqual([['id']]);
    expect(callsOf('eq')).toEqual(
      expect.arrayContaining([
        ['id', 'ex1'],
        ['restaurant_id', restaurantId],
      ]),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['hour-exceptions', restaurantId] });
    expect(mockToast).toHaveBeenCalledTimes(1);
  });

  it('remove fails when RLS lets the delete affect no row', async () => {
    setResult({ data: [], error: null });
    const { Wrapper, invalidateSpy } = createWrapper();
    const { result } = renderHook(() => useHourExceptionMutations(restaurantId), {
      wrapper: Wrapper,
    });

    await act(async () => {
      await expect(result.current.remove.mutateAsync('ex1')).rejects.toBeTruthy();
    });

    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: 'destructive',
        description: HOUR_EXCEPTION_GENERIC_ERROR,
      }),
    );
  });

  it('shows the duplicate text on a 23505 error', async () => {
    setResult({ data: null, error: { code: '23505', message: 'duplicate key value violates' } });
    const { Wrapper, invalidateSpy } = createWrapper();
    const { result } = renderHook(() => useHourExceptionMutations(restaurantId), {
      wrapper: Wrapper,
    });

    await act(async () => {
      await expect(
        result.current.create.mutateAsync({
          date: '2026-12-24',
          kind: 'closed',
          time: '',
          label: '',
        }),
      ).rejects.toBeTruthy();
    });

    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: 'destructive',
        description: HOUR_EXCEPTION_DUPLICATE_ERROR,
      }),
    );
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('shows the generic text and not the raw error on other errors', async () => {
    setResult({ data: null, error: { code: '42501', message: 'permission denied secret' } });
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useHourExceptionMutations(restaurantId), {
      wrapper: Wrapper,
    });

    await act(async () => {
      await expect(result.current.remove.mutateAsync('ex1')).rejects.toBeTruthy();
    });

    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: 'destructive',
        description: HOUR_EXCEPTION_GENERIC_ERROR,
      }),
    );
    const serialized = JSON.stringify(mockToast.mock.calls);
    expect(serialized).not.toContain('permission denied secret');
  });
});
