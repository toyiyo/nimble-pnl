import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: mocks.rpc, from: mocks.from },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { useCalculateOpeningBalance } from '@/hooks/useCalculateOpeningBalance';

function wrapper({ children }: { children: React.ReactNode }) {
  return React.createElement(QueryClientProvider, { client: new QueryClient() }, children);
}

// The database derives the entry day and the amounts, and it writes the entry.
// supabase/tests/81_other_posting.test.sql covers that work.
describe('useCalculateOpeningBalance', () => {
  beforeEach(() => vi.clearAllMocks());

  it('calls set_opening_balance and writes no table from the browser', async () => {
    mocks.rpc.mockResolvedValue({
      data: { opening_balance: 800, current_balance: 1000, net_change: 200, opening_date: '2026-01-31', journal_entry_id: 'je' },
      error: null,
    });
    const { result } = renderHook(() => useCalculateOpeningBalance(), { wrapper });

    const value = await result.current.mutateAsync('rest-1');

    expect(mocks.rpc.mock.calls).toEqual([['set_opening_balance', { p_restaurant_id: 'rest-1' }]]);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(value).toEqual({ openingBalance: 800, currentBankBalance: 1000, netChange: 200, openingDate: '2026-01-31' });
  });

  it('raises the database error', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: new Error('Opening balance already set') });
    const { result } = renderHook(() => useCalculateOpeningBalance(), { wrapper });
    await expect(result.current.mutateAsync('rest-1')).rejects.toThrow('Opening balance already set');
  });
});
