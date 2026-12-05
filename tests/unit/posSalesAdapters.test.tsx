import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

import { useShift4SalesAdapter } from '@/hooks/adapters/useShift4SalesAdapter';
import { useSquareSalesAdapter } from '@/hooks/adapters/useSquareSalesAdapter';
import { useToastSalesAdapter } from '@/hooks/adapters/useToastSalesAdapter';
import type { useSquareIntegration } from '@/hooks/useSquareIntegration';
import type { useToastIntegration } from '@/hooks/useToastIntegration';
import type { Tables } from '@/integrations/supabase/types';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  toast: vi.fn(),
  useSquareIntegration: vi.fn<typeof useSquareIntegration>(),
  useToastIntegration: vi.fn<typeof useToastIntegration>(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: mocks.from,
    rpc: mocks.rpc,
  },
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock('@/hooks/useSquareIntegration', () => ({
  useSquareIntegration: mocks.useSquareIntegration,
}));

vi.mock('@/hooks/useToastIntegration', () => ({
  useToastIntegration: mocks.useToastIntegration,
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** from('shift4_connections').select(...).eq(...).maybeSingle() */
function mockShift4ConnectionQuery(
  row: Pick<Tables<'shift4_connections'>, 'id' | 'connected_at' | 'last_sync_at'> | null,
) {
  const maybeSingle = vi.fn().mockResolvedValue({ data: row, error: null });
  const eq = vi.fn().mockReturnValue({ maybeSingle });
  const select = vi.fn().mockReturnValue({ eq });
  mocks.from.mockReturnValue({ select });
  return { select, eq, maybeSingle };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Shift4
// ---------------------------------------------------------------------------

describe('useShift4SalesAdapter connection check', () => {
  it('reports a connected status from the shift4_connections row', async () => {
    const { select, eq } = mockShift4ConnectionQuery({
      id: 'shift4-conn-1',
      connected_at: '2026-01-10T15:00:00Z',
      last_sync_at: '2026-02-01T08:30:00Z',
    });

    const { result } = renderHook(() => useShift4SalesAdapter('rest-1'));

    await waitFor(() => expect(result.current.isConnected).toBe(true));

    expect(mocks.from).toHaveBeenCalledWith('shift4_connections');
    expect(select).toHaveBeenCalledWith('id, connected_at, last_sync_at');
    expect(eq).toHaveBeenCalledWith('restaurant_id', 'rest-1');
    expect(result.current.getIntegrationStatus()).toEqual({
      system: 'shift4',
      isConnected: true,
      isConfigured: true,
      lastSyncAt: '2026-02-01T08:30:00Z',
      connectionId: 'shift4-conn-1',
    });
  });

  it('uses connected_at as lastSyncAt when the row has no last_sync_at', async () => {
    mockShift4ConnectionQuery({
      id: 'shift4-conn-2',
      connected_at: '2026-01-10T15:00:00Z',
      last_sync_at: null,
    });

    const { result } = renderHook(() => useShift4SalesAdapter('rest-1'));

    await waitFor(() => expect(result.current.isConnected).toBe(true));

    expect(result.current.getIntegrationStatus().lastSyncAt).toBe('2026-01-10T15:00:00Z');
    expect(result.current.getIntegrationStatus().connectionId).toBe('shift4-conn-2');
  });

  it('reports not connected when no shift4_connections row comes back', async () => {
    mockShift4ConnectionQuery({
      id: 'shift4-conn-1',
      connected_at: '2026-01-10T15:00:00Z',
      last_sync_at: '2026-02-01T08:30:00Z',
    });

    const { result, rerender } = renderHook(
      ({ restaurantId }: { restaurantId: string }) => useShift4SalesAdapter(restaurantId),
      { initialProps: { restaurantId: 'rest-1' } },
    );

    await waitFor(() => expect(result.current.isConnected).toBe(true));

    const { eq } = mockShift4ConnectionQuery(null);
    rerender({ restaurantId: 'rest-2' });

    await waitFor(() => expect(result.current.isConnected).toBe(false));

    expect(eq).toHaveBeenCalledWith('restaurant_id', 'rest-2');
    expect(console.error).not.toHaveBeenCalled();
    expect(result.current.getIntegrationStatus()).toEqual({
      system: 'shift4',
      isConnected: false,
      isConfigured: false,
      lastSyncAt: undefined,
      connectionId: undefined,
    });
  });
});

// ---------------------------------------------------------------------------
// Square
// ---------------------------------------------------------------------------

describe('useSquareSalesAdapter syncToUnified', () => {
  beforeEach(() => {
    mocks.useSquareIntegration.mockReturnValue({
      isConnected: true,
      connection: { id: 'square-conn-1', connected_at: '2026-01-05T12:00:00Z' },
    } as unknown as ReturnType<typeof useSquareIntegration>);
  });

  it('calls sync_square_to_unified_sales for the restaurant and returns the synced count', async () => {
    mocks.rpc.mockResolvedValue({ data: 12, error: null });

    const { result } = renderHook(() => useSquareSalesAdapter('rest-1'));
    const synced = await result.current.syncToUnified('rest-1');

    expect(synced).toBe(12);
    expect(mocks.useSquareIntegration).toHaveBeenCalledWith('rest-1');
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith('sync_square_to_unified_sales', {
      p_restaurant_id: 'rest-1',
    });
    expect(mocks.toast).toHaveBeenCalledWith({
      title: 'Sales synced',
      description: '12 new sales records synced from Square.',
    });
  });

  it('returns 0 and shows no toast when the RPC syncs no rows', async () => {
    mocks.rpc.mockResolvedValue({ data: 0, error: null });

    const { result } = renderHook(() => useSquareSalesAdapter('rest-1'));
    const synced = await result.current.syncToUnified('rest-1');

    expect(synced).toBe(0);
    expect(mocks.rpc).toHaveBeenCalledWith('sync_square_to_unified_sales', {
      p_restaurant_id: 'rest-1',
    });
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('returns 0 and shows a destructive toast when the RPC fails', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: new Error('permission denied for function') });

    const { result } = renderHook(() => useSquareSalesAdapter('rest-1'));
    const synced = await result.current.syncToUnified('rest-1');

    expect(synced).toBe(0);
    expect(mocks.toast).toHaveBeenCalledWith({
      title: 'Error syncing sales',
      description: 'permission denied for function',
      variant: 'destructive',
    });
  });

  it('does not call the RPC when Square is not connected', async () => {
    mocks.useSquareIntegration.mockReturnValue({
      isConnected: false,
      connection: null,
    } as unknown as ReturnType<typeof useSquareIntegration>);

    const { result } = renderHook(() => useSquareSalesAdapter('rest-1'));
    const synced = await result.current.syncToUnified('rest-1');

    expect(synced).toBe(0);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------

describe('useToastSalesAdapter syncToUnified', () => {
  beforeEach(() => {
    mocks.useToastIntegration.mockReturnValue({
      isConnected: true,
      connection: {
        id: 'toast-conn-1',
        connected_at: '2026-01-05T12:00:00Z',
        last_sync_at: '2026-03-01T06:00:00Z',
      },
    } as unknown as ReturnType<typeof useToastIntegration>);
  });

  it('calls sync_toast_to_unified_sales with the given date range and returns the synced count', async () => {
    mocks.rpc.mockResolvedValue({ data: 40, error: null });

    const { result } = renderHook(() => useToastSalesAdapter('rest-1'));
    const synced = await result.current.syncToUnified('rest-1', '2026-03-01', '2026-03-07');

    expect(synced).toBe(40);
    expect(mocks.useToastIntegration).toHaveBeenCalledWith('rest-1');
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith('sync_toast_to_unified_sales', {
      p_restaurant_id: 'rest-1',
      p_start_date: '2026-03-01',
      p_end_date: '2026-03-07',
    });
    expect(mocks.toast).toHaveBeenCalledWith({
      title: 'Sales synced',
      description: '40 new sales records synced from Toast.',
    });
  });

  // Pins the current default range, which uses UTC dates.
  it('syncs the last 7 UTC days when no date range is given', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-15T12:00:00Z'));
    mocks.rpc.mockResolvedValue({ data: 3, error: null });

    const { result } = renderHook(() => useToastSalesAdapter('rest-1'));
    const synced = await result.current.syncToUnified('rest-1');

    expect(synced).toBe(3);
    expect(mocks.rpc).toHaveBeenCalledWith('sync_toast_to_unified_sales', {
      p_restaurant_id: 'rest-1',
      p_start_date: '2026-03-08',
      p_end_date: '2026-03-15',
    });
  });

  it('returns 0 and shows a destructive toast when the RPC fails', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: new Error('canceling statement due to statement timeout') });

    const { result } = renderHook(() => useToastSalesAdapter('rest-1'));
    const synced = await result.current.syncToUnified('rest-1', '2026-03-01', '2026-03-07');

    expect(synced).toBe(0);
    expect(mocks.toast).toHaveBeenCalledWith({
      title: 'Error syncing sales',
      description: 'canceling statement due to statement timeout',
      variant: 'destructive',
    });
  });

  it('does not call the RPC when Toast is not connected', async () => {
    mocks.useToastIntegration.mockReturnValue({
      isConnected: false,
      connection: null,
    } as unknown as ReturnType<typeof useToastIntegration>);

    const { result } = renderHook(() => useToastSalesAdapter('rest-1'));
    const synced = await result.current.syncToUnified('rest-1', '2026-03-01', '2026-03-07');

    expect(synced).toBe(0);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
