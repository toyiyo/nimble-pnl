import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { useReconciliation, useReconciliationMutations } from '@/hooks/useBankReconciliations';
import { useCloseChecklist, useMonthCloseMutations } from '@/hooks/useMonthClose';

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return React.createElement(QueryClientProvider, { client }, children);
}

describe('reconciliation hooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rpc.mockResolvedValue({ data: null, error: null });
  });

  it('starts with the statement date and the amounts, and no start balance', async () => {
    mocks.rpc.mockResolvedValue({ data: 'rec-1', error: null });
    const { result } = renderHook(() => useReconciliationMutations('r1'), { wrapper });
    const id = await act(() => result.current.start.mutateAsync({
      bankId: 'bank-1', statementDate: '2025-01-31', endBalance: 1295, interest: 5, fee: 10,
    }));
    expect(id).toBe('rec-1');
    expect(mocks.rpc).toHaveBeenCalledWith('start_bank_reconciliation', {
      p_connected_bank_id: 'bank-1', p_statement_date: '2025-01-31',
      p_end_balance: 1295, p_interest: 5, p_fee: 10,
    });
  });

  it('shows the server totals after a clear mark', async () => {
    mocks.rpc.mockImplementation((fn: string) => Promise.resolve({
      error: null,
      data: fn === 'get_bank_reconciliation'
        ? { id: 'rec-1', status: 'in_progress', difference: 100, lines: [{ line_id: 'l1', state: 'uncleared', amount: 100 }] }
        : { difference: 0, cleared_total: 100 },
    }));
    const { result } = renderHook(() => ({
      detail: useReconciliation('rec-1'), mutations: useReconciliationMutations('r1'),
    }), { wrapper });
    await waitFor(() => expect(result.current.detail.data?.difference).toBe(100));
    await act(() => result.current.mutations.setCleared.mutateAsync({ id: 'rec-1', lineIds: ['l1'], cleared: true }));
    await waitFor(() => expect(result.current.detail.data?.difference).toBe(0));
    expect(result.current.detail.data?.lines[0].state).toBe('cleared');
  });

  it('sends the reason of an undo', async () => {
    const { result } = renderHook(() => useReconciliationMutations('r1'), { wrapper });
    await act(() => result.current.undo.mutateAsync({ id: 'rec-1', reason: 'Wrong statement' }));
    expect(mocks.rpc).toHaveBeenCalledWith('undo_bank_reconciliation', { p_reconciliation_id: 'rec-1', p_reason: 'Wrong statement' });
  });
});

describe('month close hooks', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads the checklist of the earlier months too', async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    const { result } = renderHook(() => useCloseChecklist('r1', '2025-03-01'), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mocks.rpc).toHaveBeenCalledWith('get_close_checklist', {
      p_restaurant_id: 'r1', p_month: '2025-03-01', p_include_earlier: true,
    });
  });

  it('closes with the reasons and reopens with a reason', async () => {
    mocks.rpc.mockResolvedValue({ data: { action: 'closed', months: ['2025-03-01'] }, error: null });
    const { result } = renderHook(() => useMonthCloseMutations('r1'), { wrapper });
    await act(() => result.current.close.mutateAsync({ month: '2025-03-01', reasons: { uncategorized: 'x' }, includeEarlier: true }));
    expect(mocks.rpc).toHaveBeenCalledWith('close_fiscal_month', {
      p_restaurant_id: 'r1', p_month: '2025-03-01', p_reasons: { uncategorized: 'x' }, p_include_earlier: true,
    });
    await act(() => result.current.reopen.mutateAsync({ month: '2025-03-01', reason: 'Late bill' }));
    expect(mocks.rpc).toHaveBeenCalledWith('reopen_fiscal_month', {
      p_restaurant_id: 'r1', p_month: '2025-03-01', p_reason: 'Late bill',
    });
  });
});
