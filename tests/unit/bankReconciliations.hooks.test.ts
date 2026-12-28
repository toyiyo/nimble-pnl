import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mocks.rpc, from: mocks.from } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import {
  useBankPostingRoles, useOldReconciledMarks, useReconciliation, useReconciliationAccounts, useReconciliationChanges,
  useReconciliationMutations, useReconciliationReports,
} from '@/hooks/useBankReconciliations';
import { useCloseChecklist, useCloseMonths, useMonthCloseMutations } from '@/hooks/useMonthClose';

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
      bankId: 'bank-1', accountId: 'acct-1', statementDate: '2025-01-31', endBalance: 1295, interest: 5, fee: 10,
    }));
    expect(id).toBe('rec-1');
    expect(mocks.rpc).toHaveBeenCalledWith('start_bank_reconciliation', {
      p_connected_bank_id: 'bank-1', p_account_id: 'acct-1', p_statement_date: '2025-01-31',
      p_end_balance: 1295, p_interest: 5, p_fee: 10,
    });
  });

  it('shows the server totals after a clear mark', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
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
    // A mark can stop a change from the bank, so the list of these changes loads again.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['bank-feed-changes', 'r1'] });
    invalidate.mockRestore();
  });

  it('waits for the new lines after a change of the statement details', async () => {
    let date = '2025-01-31';
    mocks.rpc.mockImplementation((fn: string) => (fn === 'get_bank_reconciliation'
      ? new Promise((resolve) => { const d = date; setTimeout(() => resolve({ data: { id: 'rec-1', statement_date: d, lines: [] }, error: null }), 30); })
      : Promise.resolve({ data: 'rec-1', error: null })));
    const { result } = renderHook(() => ({
      detail: useReconciliation('rec-1'), mutations: useReconciliationMutations('r1'),
    }), { wrapper });
    await waitFor(() => expect(result.current.detail.data?.statement_date).toBe('2025-01-31'));
    date = '2025-02-28';
    await act(() => result.current.mutations.start.mutateAsync({ bankId: 'b1', accountId: 'a1', statementDate: date, endBalance: 1, interest: 0, fee: 0 }));
    expect(result.current.detail.data?.statement_date).toBe('2025-02-28');
  });

  it('sends the reason of an undo', async () => {
    const { result } = renderHook(() => useReconciliationMutations('r1'), { wrapper });
    await act(() => result.current.undo.mutateAsync({ id: 'rec-1', reason: 'Wrong statement' }));
    expect(mocks.rpc).toHaveBeenCalledWith('undo_bank_reconciliation', { p_reconciliation_id: 'rec-1', p_reason: 'Wrong statement' });
  });
});

describe('old reconciled marks', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads the marks only for an owner', async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    const { result, rerender } = renderHook(({ on }) => useOldReconciledMarks('r1', on), { wrapper, initialProps: { on: false } });
    expect(mocks.rpc).not.toHaveBeenCalled();
    rerender({ on: true });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mocks.rpc).toHaveBeenCalledWith('get_old_reconciled_marks', { p_restaurant_id: 'r1' });
  });

  it('sends the token of the preview with the confirm', async () => {
    mocks.rpc.mockResolvedValue({ data: { cleared: 3 }, error: null });
    const { result } = renderHook(() => useReconciliationMutations('r1'), { wrapper });
    await act(() => result.current.clearOldMarks.mutateAsync('token-1'));
    expect(mocks.rpc).toHaveBeenCalledWith('clear_old_reconciled_marks', {
      p_restaurant_id: 'r1', p_preview_token: 'token-1', p_confirm: true,
    });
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
    await act(() => result.current.close.mutateAsync({ month: '2025-03-01', reasons: { uncategorized: { reason: 'x', count: 2 } }, includeEarlier: true }));
    expect(mocks.rpc).toHaveBeenCalledWith('close_fiscal_month', {
      p_restaurant_id: 'r1', p_month: '2025-03-01', p_reasons: { uncategorized: { reason: 'x', count: 2 } }, p_include_earlier: true,
    });
    await act(() => result.current.reopen.mutateAsync({ month: '2025-03-01', reason: 'Late bill' }));
    expect(mocks.rpc).toHaveBeenCalledWith('reopen_fiscal_month', {
      p_restaurant_id: 'r1', p_month: '2025-03-01', p_reason: 'Late bill',
    });
  });
});

describe('read hooks and the other mutations', () => {
  // Each builder method returns the builder. An await gives the response.
  function table(response: unknown) {
    const calls: [string, unknown[]][] = [];
    const builder: Record<string, unknown> = {
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(response).then(resolve),
    };
    for (const name of ['select', 'eq', 'neq', 'in', 'order', 'limit', 'upsert']) {
      builder[name] = (...args: unknown[]) => { calls.push([name, args]); return builder; };
    }
    mocks.from.mockReturnValue(builder);
    return calls;
  }
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rpc.mockResolvedValue({ data: [], error: null });
  });

  it.each([
    ['get_reconciliation_accounts', () => useReconciliationAccounts('r1')],
    ['get_reconciliation_changes', () => useReconciliationChanges('r1')],
    ['get_close_months', () => useCloseMonths('r1')],
  ] as const)('%s reads one restaurant and gives its error', async (fn, hook) => {
    const ok = renderHook<{ isSuccess: boolean; error: Error | null }, unknown>(hook, { wrapper });
    await waitFor(() => expect(ok.result.current.isSuccess).toBe(true));
    expect(mocks.rpc).toHaveBeenCalledWith(fn, { p_restaurant_id: 'r1' });
    mocks.rpc.mockResolvedValue({ data: null, error: new Error('no access') });
    const bad = renderHook<{ isSuccess: boolean; error: Error | null }, unknown>(hook, { wrapper });
    await waitFor(() => expect(bad.result.current.error?.message).toBe('no access'));
  });

  it('reads the saved reports of the restaurant without the open ones', async () => {
    const calls = table({ data: [{ id: 'rec-1', account: { account_name: 'Test Checking' } }], error: null });
    const { result } = renderHook(() => useReconciliationReports('r1'), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual([{ id: 'rec-1', account_name: 'Test Checking' }]));
    expect(calls).toContainEqual(['eq', ['restaurant_id', 'r1']]);
    expect(calls).toContainEqual(['neq', ['status', 'in_progress']]);
  });

  it('gives the posting account of each role', async () => {
    table({ data: [{ role: 'bank_fees', account_id: 'a2' }], error: null });
    const { result } = renderHook(() => useBankPostingRoles('r1'), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual({ bank_fees: 'a2' }));
  });

  it('saves a posting account, finishes and cancels', async () => {
    const calls = table({ error: null });
    const { result } = renderHook(() => useReconciliationMutations('r1'), { wrapper });
    await act(() => result.current.setPostingRole.mutateAsync({ role: 'bank_fees', accountId: 'a2' }));
    expect(calls[0]).toEqual(['upsert', [
      { restaurant_id: 'r1', role: 'bank_fees', qualifier: '', account_id: 'a2' },
      { onConflict: 'restaurant_id,role,qualifier' },
    ]]);
    await act(() => result.current.finish.mutateAsync('rec-1'));
    await act(() => result.current.cancel.mutateAsync('rec-2'));
    expect(mocks.rpc).toHaveBeenCalledWith('finish_bank_reconciliation', { p_reconciliation_id: 'rec-1' });
    expect(mocks.rpc).toHaveBeenCalledWith('cancel_bank_reconciliation', { p_reconciliation_id: 'rec-2' });
  });
});
