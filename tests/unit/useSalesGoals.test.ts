import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const fromMock = vi.hoisted(() => vi.fn());
const rpcMock = vi.hoisted(() => vi.fn());
const capabilities = vi.hoisted(() => ({ set: new Set<string>() }));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: fromMock, rpc: rpcMock },
}));

vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasCapability: (cap: string) => capabilities.set.has(cap),
    isResolved: true,
  }),
}));

import {
  GOAL_ARCHIVE_FAILED_MESSAGE,
  GoalConflictError,
  salesGoalProgressKey,
  salesGoalItemOptionsKey,
  useSalesGoalProgress,
  useSalesGoalItemOptions,
  useSaveSalesGoal,
  useArchiveSalesGoal,
  type SalesGoalProgressData,
  type SaveSalesGoalInput,
} from '@/hooks/useSalesGoals';
import { getTodayInTimezone } from '@/lib/timezone';

const RESTAURANT = 'rest-1';
const TZ = 'America/New_York';

function createClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client }, children);
  };
}

/** insert(row), with no select: the create does not read the new row. */
function makeInsertChain(resolved: { data: unknown; error: unknown }) {
  const insert = vi.fn().mockResolvedValue(resolved);
  return { insert };
}

/** update(row).eq().eq().eq().select('id') */
function makeGuardedUpdateChain(resolved: { data: unknown; error: unknown }) {
  const select = vi.fn().mockResolvedValue(resolved);
  const eqCalls: unknown[][] = [];
  const builder: Record<string, unknown> = {};
  builder.eq = vi.fn((...args: unknown[]) => {
    eqCalls.push(args);
    return builder;
  });
  builder.select = select;
  const update = vi.fn(() => builder);
  return { update, select, eqCalls, eq: builder.eq as ReturnType<typeof vi.fn> };
}

/** update(row).eq('id', id).select('id') */
function makeArchiveChain(resolved: { data: unknown; error: unknown }) {
  const select = vi.fn().mockResolvedValue(resolved);
  const eq = vi.fn(() => ({ select }));
  const update = vi.fn(() => ({ eq }));
  return { update, eq, select };
}

const goalA = {
  id: 'goal-a',
  updated_at: '2026-12-10T15:04:05.123456+00:00',
  name: 'Waffle bowls',
  item_names: ['Waffle Bowl'],
  pos_system: null,
  target_type: 'units' as const,
  target_value: 1000,
  period: 'month' as const,
  periods: [],
};
const goalB = { ...goalA, id: 'goal-b', name: 'Cones' };

const input: SaveSalesGoalInput = {
  name: 'Waffle bowls',
  item_names: ['Waffle Bowl', 'Cone'],
  pos_system: 'toast',
  target_type: 'units',
  target_value: 1000,
  period: 'month',
};

beforeEach(() => {
  vi.clearAllMocks();
  capabilities.set = new Set(['view:goals', 'manage:goals']);
});

describe('query keys', () => {
  it('progress key holds the restaurant and the local today', () => {
    expect(salesGoalProgressKey(RESTAURANT, '2026-12-14')).toEqual([
      'sales-goal-progress',
      RESTAURANT,
      '2026-12-14',
    ]);
  });

  it('item options key holds the restaurant', () => {
    expect(salesGoalItemOptionsKey(RESTAURANT)).toEqual(['sales-goal-item-options', RESTAURANT]);
  });
});

describe('useSalesGoalProgress', () => {
  it('calls get_sales_goal_progress and caches under the key with today', async () => {
    const payload: SalesGoalProgressData = { today: '2026-12-14', goals: [goalA] };
    rpcMock.mockResolvedValue({ data: payload, error: null });
    const client = createClient();

    const { result } = renderHook(() => useSalesGoalProgress(RESTAURANT, TZ), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(rpcMock).toHaveBeenCalledWith('get_sales_goal_progress', {
      p_restaurant_id: RESTAURANT,
      p_periods: 6,
    });
    expect(result.current.data).toEqual(payload);
    const today = getTodayInTimezone(TZ);
    expect(client.getQueryData(salesGoalProgressKey(RESTAURANT, today))).toEqual(payload);
  });

  it('uses the America/Chicago date in the key for an invalid zone', async () => {
    rpcMock.mockResolvedValue({ data: { today: '2026-12-14', goals: [] }, error: null });
    const client = createClient();
    const { result } = renderHook(() => useSalesGoalProgress(RESTAURANT, 'Not/AZone'), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const today = getTodayInTimezone('America/Chicago');
    expect(client.getQueryData(salesGoalProgressKey(RESTAURANT, today))).toBeDefined();
  });

  it('moves the key to the new local date at midnight on an idle page', async () => {
    // Fake only Date: waitFor needs the real timers.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // 04:59:30 UTC is 23:59:30 on 2026-12-14 in New York.
      vi.setSystemTime(new Date('2026-12-15T04:59:30Z'));
      const oldDay: SalesGoalProgressData = { today: '2026-12-14', goals: [goalA] };
      let resolveNewDay: (value: unknown) => void = () => undefined;
      rpcMock
        .mockResolvedValueOnce({ data: oldDay, error: null })
        .mockReturnValueOnce(new Promise((resolve) => (resolveNewDay = resolve)));
      const client = createClient();
      const { result } = renderHook(() => useSalesGoalProgress(RESTAURANT, TZ), {
        wrapper: wrapperFor(client),
      });
      await waitFor(() =>
        expect(client.getQueryData(salesGoalProgressKey(RESTAURANT, '2026-12-14'))).toBeDefined(),
      );

      // One minute later the tab gets focus. useTodayInTimezone reads the new date.
      vi.setSystemTime(new Date('2026-12-15T05:00:30Z'));
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
      });

      // The old grid stays while the new date loads: no skeleton flash.
      await waitFor(() => expect(rpcMock).toHaveBeenCalledTimes(2));
      expect(result.current.isLoading).toBe(false);
      expect(result.current.isPlaceholderData).toBe(true);
      expect(result.current.data).toEqual(oldDay);

      await act(async () => {
        resolveNewDay({ data: { today: '2026-12-15', goals: [] }, error: null });
      });
      await waitFor(() =>
        expect(client.getQueryData(salesGoalProgressKey(RESTAURANT, '2026-12-15'))).toBeDefined(),
      );
      expect(result.current.isPlaceholderData).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not show the old restaurant goals while a new restaurant loads', async () => {
    rpcMock
      .mockResolvedValueOnce({ data: { today: '2026-12-14', goals: [goalA] }, error: null })
      .mockReturnValueOnce(new Promise(() => undefined));
    const client = createClient();
    const { result, rerender } = renderHook(
      ({ restaurantId }) => useSalesGoalProgress(restaurantId, TZ),
      { wrapper: wrapperFor(client), initialProps: { restaurantId: RESTAURANT } },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    rerender({ restaurantId: 'rest-2' });

    await waitFor(() => expect(rpcMock).toHaveBeenCalledTimes(2));
    expect(result.current.data).toBeUndefined();
    expect(result.current.isLoading).toBe(true);
  });

  it('fetches again each minute while the server date is before the key date', async () => {
    const client = createClient();
    const today = getTodayInTimezone(TZ);
    rpcMock.mockResolvedValue({ data: { today: '2000-01-01', goals: [] }, error: null });
    renderHook(() => useSalesGoalProgress(RESTAURANT, TZ), { wrapper: wrapperFor(client) });
    const key = salesGoalProgressKey(RESTAURANT, today);
    await waitFor(() => expect(client.getQueryData(key)).toBeDefined());

    const query = client.getQueryCache().find({ queryKey: key });
    const interval = query?.options.refetchInterval;
    expect(typeof interval).toBe('function');
    const evaluate = interval as (q: NonNullable<typeof query>) => number | false;
    expect(evaluate(query!)).toBe(60_000);

    query!.setData({ today, goals: [] });
    expect(evaluate(query!)).toBe(false);
    client.clear();
  });

  it('is disabled without view:goals', async () => {
    capabilities.set = new Set();
    const { result } = renderHook(() => useSalesGoalProgress(RESTAURANT, TZ), {
      wrapper: wrapperFor(createClient()),
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(rpcMock).not.toHaveBeenCalled();
    expect(result.current.fetchStatus).toBe('idle');
  });

  it('is disabled without a restaurant', async () => {
    const { result } = renderHook(() => useSalesGoalProgress(null, TZ), {
      wrapper: wrapperFor(createClient()),
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(rpcMock).not.toHaveBeenCalled();
    expect(result.current.fetchStatus).toBe('idle');
  });

  it('puts an RPC error in the hook result', async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: 'permission denied', code: '42501' } });
    const { result } = renderHook(() => useSalesGoalProgress(RESTAURANT, TZ), {
      wrapper: wrapperFor(createClient()),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeTruthy();
  });
});

describe('useSalesGoalItemOptions', () => {
  it('calls get_sales_goal_item_options while the dialog is open', async () => {
    const payload = { items: [{ item_name: 'Cone', pos_system: 'toast', units: 4 }], pos_systems: ['toast'] };
    rpcMock.mockResolvedValue({ data: payload, error: null });
    const client = createClient();

    const { result } = renderHook(() => useSalesGoalItemOptions(RESTAURANT, true), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(rpcMock).toHaveBeenCalledWith('get_sales_goal_item_options', {
      p_restaurant_id: RESTAURANT,
    });
    expect(client.getQueryData(salesGoalItemOptionsKey(RESTAURANT))).toEqual(payload);
  });

  it('is disabled while the dialog is closed', async () => {
    renderHook(() => useSalesGoalItemOptions(RESTAURANT, false), {
      wrapper: wrapperFor(createClient()),
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it('is disabled without manage:goals', async () => {
    capabilities.set = new Set(['view:goals']);
    renderHook(() => useSalesGoalItemOptions(RESTAURANT, true), {
      wrapper: wrapperFor(createClient()),
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it('is disabled without a restaurant', async () => {
    renderHook(() => useSalesGoalItemOptions(undefined, true), {
      wrapper: wrapperFor(createClient()),
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it('puts an RPC error in the hook result', async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: 'boom' } });
    const { result } = renderHook(() => useSalesGoalItemOptions(RESTAURANT, true), {
      wrapper: wrapperFor(createClient()),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
  });
});

describe('useSaveSalesGoal', () => {
  it('create inserts explicit columns, without is_active or created_by', async () => {
    const chain = makeInsertChain({ data: null, error: null });
    fromMock.mockReturnValue({ insert: chain.insert });
    const client = createClient();

    const { result } = renderHook(() => useSaveSalesGoal(RESTAURANT), {
      wrapper: wrapperFor(client),
    });
    await act(async () => {
      await result.current.mutateAsync(input);
    });

    expect(fromMock).toHaveBeenCalledWith('sales_goals');
    expect(chain.insert).toHaveBeenCalledWith({
      restaurant_id: RESTAURANT,
      name: 'Waffle bowls',
      item_names: ['Waffle Bowl', 'Cone'],
      pos_system: 'toast',
      target_type: 'units',
      target_value: 1000,
      period: 'month',
    });
    const row = (chain.insert.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(row).not.toHaveProperty('is_active');
    expect(row).not.toHaveProperty('created_by');
  });

  it('edit updates explicit columns and guards on id, is_active and the loaded updated_at', async () => {
    const chain = makeGuardedUpdateChain({ data: [{ id: 'goal-a' }], error: null });
    fromMock.mockReturnValue({ update: chain.update });

    const { result } = renderHook(() => useSaveSalesGoal(RESTAURANT), {
      wrapper: wrapperFor(createClient()),
    });
    await act(async () => {
      await result.current.mutateAsync({
        ...input,
        id: 'goal-a',
        loadedUpdatedAt: goalA.updated_at,
      });
    });

    expect(chain.update).toHaveBeenCalledWith({
      name: 'Waffle bowls',
      item_names: ['Waffle Bowl', 'Cone'],
      pos_system: 'toast',
      target_type: 'units',
      target_value: 1000,
      period: 'month',
    });
    const row = (chain.update.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(row).not.toHaveProperty('is_active');
    expect(row).not.toHaveProperty('restaurant_id');
    expect(chain.eqCalls).toEqual([
      ['id', 'goal-a'],
      ['is_active', true],
      ['updated_at', goalA.updated_at],
    ]);
    expect(chain.select).toHaveBeenCalledWith('id');
  });

  it('edit with zero rows back throws GoalConflictError', async () => {
    const chain = makeGuardedUpdateChain({ data: [], error: null });
    fromMock.mockReturnValue({ update: chain.update });
    const client = createClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    const { result } = renderHook(() => useSaveSalesGoal(RESTAURANT), {
      wrapper: wrapperFor(client),
    });
    let caught: unknown;
    await act(async () => {
      try {
        await result.current.mutateAsync({ ...input, id: 'goal-a', loadedUpdatedAt: goalA.updated_at });
      } catch (err) {
        caught = err;
      }
    });

    expect(caught).toBeInstanceOf(GoalConflictError);
    await waitFor(() => expect(result.current.error).toBeInstanceOf(GoalConflictError));
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('a database error reaches the hook result', async () => {
    const chain = makeInsertChain({ data: null, error: { message: 'new row violates check' } });
    fromMock.mockReturnValue({ insert: chain.insert });

    const { result } = renderHook(() => useSaveSalesGoal(RESTAURANT), {
      wrapper: wrapperFor(createClient()),
    });
    await act(async () => {
      await result.current.mutateAsync(input).catch(() => undefined);
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).not.toBeInstanceOf(GoalConflictError);
  });

  it('success invalidates the progress prefix', async () => {
    const chain = makeInsertChain({ data: null, error: null });
    fromMock.mockReturnValue({ insert: chain.insert });
    const client = createClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    const { result } = renderHook(() => useSaveSalesGoal(RESTAURANT), {
      wrapper: wrapperFor(client),
    });
    await act(async () => {
      await result.current.mutateAsync(input);
    });

    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['sales-goal-progress', RESTAURANT] });
  });

  it('ends the save without a wait for the progress refetch', async () => {
    const chain = makeInsertChain({ data: null, error: null });
    fromMock.mockReturnValue({ insert: chain.insert });
    const client = createClient();
    // The refetch never ends, as on a network that hangs.
    vi.spyOn(client, 'invalidateQueries').mockReturnValue(new Promise<void>(() => undefined));

    const { result } = renderHook(() => useSaveSalesGoal(RESTAURANT), {
      wrapper: wrapperFor(client),
    });
    await act(async () => {
      await result.current.mutateAsync(input);
    });

    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(result.current.isSuccess).toBe(true);
  });
});

describe('useArchiveSalesGoal', () => {
  it('sets is_active = false on the goal id', async () => {
    const chain = makeArchiveChain({ data: [{ id: 'goal-a' }], error: null });
    fromMock.mockReturnValue({ update: chain.update });

    const { result } = renderHook(() => useArchiveSalesGoal(RESTAURANT), {
      wrapper: wrapperFor(createClient()),
    });
    await act(async () => {
      await result.current.mutateAsync('goal-a');
    });

    expect(fromMock).toHaveBeenCalledWith('sales_goals');
    expect(chain.update).toHaveBeenCalledWith({ is_active: false });
    expect(chain.eq).toHaveBeenCalledWith('id', 'goal-a');
    expect(chain.select).toHaveBeenCalledWith('id');
  });

  it('zero rows back is an error and keeps the cache', async () => {
    const chain = makeArchiveChain({ data: [], error: null });
    fromMock.mockReturnValue({ update: chain.update });
    const client = createClient();
    const key = salesGoalProgressKey(RESTAURANT, '2026-12-14');
    client.setQueryData<SalesGoalProgressData>(key, { today: '2026-12-14', goals: [goalA] });

    const { result } = renderHook(() => useArchiveSalesGoal(RESTAURANT), {
      wrapper: wrapperFor(client),
    });
    await act(async () => {
      await result.current.mutateAsync('goal-a').catch(() => undefined);
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect((result.current.error as Error).message).toBe(GOAL_ARCHIVE_FAILED_MESSAGE);
    expect(client.getQueryData<SalesGoalProgressData>(key)?.goals).toHaveLength(1);
  });

  it('removes the goal from the cached progress, then invalidates', async () => {
    const chain = makeArchiveChain({ data: [{ id: 'goal-a' }], error: null });
    fromMock.mockReturnValue({ update: chain.update });
    const client = createClient();
    const key = salesGoalProgressKey(RESTAURANT, '2026-12-14');
    client.setQueryData<SalesGoalProgressData>(key, { today: '2026-12-14', goals: [goalA, goalB] });
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();

    const { result } = renderHook(() => useArchiveSalesGoal(RESTAURANT), {
      wrapper: wrapperFor(client),
    });
    await act(async () => {
      await result.current.mutateAsync('goal-a');
    });

    const cached = client.getQueryData<SalesGoalProgressData>(key);
    expect(cached?.goals.map((g) => g.id)).toEqual(['goal-b']);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['sales-goal-progress', RESTAURANT] });
  });

  it('a database error reaches the hook result and keeps the cache', async () => {
    const chain = makeArchiveChain({ data: null, error: { message: 'denied' } });
    fromMock.mockReturnValue({ update: chain.update });
    const client = createClient();
    const key = salesGoalProgressKey(RESTAURANT, '2026-12-14');
    client.setQueryData<SalesGoalProgressData>(key, { today: '2026-12-14', goals: [goalA] });

    const { result } = renderHook(() => useArchiveSalesGoal(RESTAURANT), {
      wrapper: wrapperFor(client),
    });
    await act(async () => {
      await result.current.mutateAsync('goal-a').catch(() => undefined);
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(client.getQueryData<SalesGoalProgressData>(key)?.goals).toHaveLength(1);
  });
});
