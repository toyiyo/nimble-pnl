import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

import { useCloverSalesAdapter } from '@/hooks/adapters/useCloverSalesAdapter';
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
  invoke: vi.fn(),
  toast: vi.fn(),
  useSquareIntegration: vi.fn<typeof useSquareIntegration>(),
  useToastIntegration: vi.fn<typeof useToastIntegration>(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: mocks.from,
    rpc: mocks.rpc,
    functions: { invoke: mocks.invoke },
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

/** One unified_sales row with a value in each column. */
function unifiedSaleRow(overrides: Partial<Tables<'unified_sales'>>): Tables<'unified_sales'> {
  return {
    adjustment_type: null,
    ai_confidence: null,
    ai_reasoning: null,
    all_rules_evaluated_at: '2026-03-02T10:00:00Z',
    category_id: null,
    created_at: '2026-03-02T10:00:00Z',
    external_item_id: 'item-1',
    external_order_id: 'order-1',
    id: 'sale-1',
    is_categorized: null,
    is_split: null,
    item_name: 'Burger',
    item_type: null,
    parent_sale_id: null,
    pos_category: 'Food',
    pos_system: 'shift4',
    quantity: 2,
    raw_data: null,
    restaurant_id: 'rest-1',
    rules_evaluated_at: '2026-03-02T10:00:00Z',
    sale_date: '2026-03-01',
    sale_time: '18:30:00',
    sold_at: null,
    suggested_category_id: null,
    synced_at: '2026-03-02T09:00:00Z',
    total_price: 25,
    unaccepted_by: null,
    unit_price: 12.5,
    updated_at: null,
    ...overrides,
  };
}

/** from('unified_sales').select('*').eq(...).eq(...).order(...) */
function mockUnifiedSalesQuery(rows: Tables<'unified_sales'>[]) {
  const order = vi.fn().mockResolvedValue({ data: rows, error: null });
  const eq = vi.fn();
  eq.mockReturnValue({ eq, order });
  const select = vi.fn().mockReturnValue({ eq });
  mocks.from.mockReturnValue({ select });
  return { select, eq, order };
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

describe('useShift4SalesAdapter fetchSales', () => {
  it('keeps item_type and adjustment_type when set, and gives sale and undefined when empty', async () => {
    const { select, eq, order } = mockUnifiedSalesQuery([
      unifiedSaleRow({
        id: 'sale-tax',
        item_name: 'Sales Tax',
        item_type: 'tax',
        adjustment_type: 'tax',
      }),
      unifiedSaleRow({ id: 'sale-food', item_type: null, adjustment_type: null }),
    ]);

    // A null restaurant id skips the connection check, so from() gets only the sales query.
    const { result } = renderHook(() => useShift4SalesAdapter(null));
    const sales = await result.current.fetchSales('rest-1');

    expect(mocks.from).toHaveBeenCalledTimes(1);
    expect(mocks.from).toHaveBeenCalledWith('unified_sales');
    expect(select).toHaveBeenCalledWith('*');
    expect(eq).toHaveBeenCalledWith('restaurant_id', 'rest-1');
    expect(eq).toHaveBeenCalledWith('pos_system', 'shift4');
    expect(order).toHaveBeenCalledWith('sale_date', { ascending: false });
    expect(sales).toHaveLength(2);
    expect(sales[0]).toEqual({
      id: 'sale-tax',
      restaurantId: 'rest-1',
      posSystem: 'shift4',
      externalOrderId: 'order-1',
      externalItemId: 'item-1',
      itemName: 'Sales Tax',
      quantity: 2,
      unitPrice: 12.5,
      totalPrice: 25,
      saleDate: '2026-03-01',
      saleTime: '18:30:00',
      posCategory: 'Food',
      rawData: null,
      syncedAt: '2026-03-02T09:00:00Z',
      createdAt: '2026-03-02T10:00:00Z',
      item_type: 'tax',
      adjustment_type: 'tax',
    });
    expect(sales[1].id).toBe('sale-food');
    expect(sales[1].item_type).toBe('sale');
    expect(sales[1].adjustment_type).toBeUndefined();
  });
});

describe('useShift4SalesAdapter syncToUnified', () => {
  it.each([
    { message: 'boom', description: 'boom' },
    { message: '', description: 'Failed to sync Shift4 sales' },
  ])(
    'returns 0 and shows "$description" when the sync fails with the message "$message"',
    async ({ message, description }) => {
      mocks.invoke.mockResolvedValue({ data: null, error: new Error(message) });

      // A null restaurant id skips the connection check.
      const { result } = renderHook(() => useShift4SalesAdapter(null));
      const synced = await result.current.syncToUnified('rest-1');

      expect(synced).toBe(0);
      expect(mocks.invoke).toHaveBeenCalledWith('shift4-sync-data', {
        body: { restaurantId: 'rest-1', action: 'hourly_sync' },
      });
      expect(mocks.toast).toHaveBeenCalledTimes(1);
      expect(mocks.toast).toHaveBeenCalledWith({
        title: 'Sync Error',
        description,
        variant: 'destructive',
      });
    },
  );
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

// ---------------------------------------------------------------------------
// Clover
// ---------------------------------------------------------------------------

describe('useCloverSalesAdapter syncToUnified', () => {
  it.each([
    { message: 'boom', description: 'boom' },
    { message: '', description: 'Failed to sync Clover sales' },
  ])(
    'returns 0 and shows "$description" when the RPC fails with the message "$message"',
    async ({ message, description }) => {
      mocks.rpc.mockResolvedValue({ data: null, error: new Error(message) });

      // A null restaurant id skips the connection check.
      const { result } = renderHook(() => useCloverSalesAdapter(null));
      const synced = await result.current.syncToUnified('rest-1');

      expect(synced).toBe(0);
      expect(mocks.rpc).toHaveBeenCalledTimes(1);
      expect(mocks.rpc).toHaveBeenCalledWith('sync_clover_to_unified_sales', {
        p_restaurant_id: 'rest-1',
      });
      expect(mocks.toast).toHaveBeenCalledTimes(1);
      expect(mocks.toast).toHaveBeenCalledWith({
        title: 'Sync Error',
        description,
        variant: 'destructive',
      });
    },
  );
});
