import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useReceiptImport } from '@/hooks/useReceiptImport';

const mockSupabase = vi.hoisted(() => ({
  from: vi.fn(),
  storage: { from: vi.fn() },
  functions: { invoke: vi.fn() },
}));

vi.mock('@/integrations/supabase/client', () => ({ supabase: mockSupabase }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({
    selectedRestaurant: { restaurant_id: 'rest-123' },
  }),
}));

function makeSelectBuilder(resultData: unknown) {
  const builder: Record<string, ReturnType<typeof vi.fn>> = {};
  builder.select = vi.fn(() => builder);
  builder.eq = vi.fn(() => builder);
  builder.order = vi.fn(() => builder);
  builder.limit = vi.fn(() => builder);
  builder.maybeSingle = vi.fn().mockResolvedValue({ data: resultData, error: null });
  return builder;
}

describe('useReceiptImport — receipt select columns', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('selects pending_outflow_id and the pending_outflow embed', async () => {
    const builder = makeSelectBuilder(null);
    mockSupabase.from.mockReturnValue(builder);

    const { result } = renderHook(() => useReceiptImport());
    await result.current.findDuplicateByHash('rest-123', 'abc123');

    const columns = builder.select.mock.calls[0][0] as string;
    expect(columns).toMatch(/(^|,\s*)pending_outflow_id(\s*,|$)/);
    expect(columns).toContain('pending_outflow:pending_outflows!pending_outflow_id(id, amount, status)');
  });
});
