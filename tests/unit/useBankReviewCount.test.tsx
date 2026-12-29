import React, { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  toast: vi.fn(),
  canView: true,
}));

vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasCapability: (capability: string) => capability === 'view:transactions' && mocks.canView,
  }),
}));

import { useBankReviewCount } from '@/hooks/useBankReviewCount';

function setup(restaurantId: string | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, ...renderHook(() => useBankReviewCount(restaurantId), { wrapper }) };
}

describe('useBankReviewCount', () => {
  beforeEach(() => {
    mocks.rpc.mockReset().mockResolvedValue({ data: 1234, error: null });
    mocks.toast.mockReset();
    mocks.canView = true;
  });

  it('returns the count of the SQL function', async () => {
    const { result } = setup('r1');
    await waitFor(() => expect(result.current).toBe(1234));
    expect(mocks.rpc).toHaveBeenCalledWith('count_bank_transactions_for_review', { p_restaurant_id: 'r1' });
  });

  it('returns 0 and sends no request without a restaurant', () => {
    expect(setup(null).result.current).toBe(0);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('returns 0 and sends no request for a role that cannot see the rows', () => {
    mocks.canView = false;
    expect(setup('r1').result.current).toBe(0);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('shows the error of the request', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: new Error('timeout') });
    const { result } = setup('r1');
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Error fetching transactions', description: 'timeout', variant: 'destructive' })
      )
    );
    expect(result.current).toBe(0);
  });

  it('counts again when a change makes the bank transactions stale', async () => {
    const { client, result } = setup('r1');
    await waitFor(() => expect(result.current).toBe(1234));
    mocks.rpc.mockResolvedValue({ data: 1233, error: null });
    await client.invalidateQueries({ queryKey: ['bank-transactions'] });
    await waitFor(() => expect(result.current).toBe(1233));
  });
});
