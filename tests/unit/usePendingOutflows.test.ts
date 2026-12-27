import React, { ReactNode } from 'react';
import { renderHook, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePendingOutflowMutations } from '@/hooks/usePendingOutflows';
import { toast } from 'sonner';

const mockSupabase = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
}));

const mockRestaurantContext = vi.hoisted(() => ({
  selectedRestaurant: { restaurant_id: 'rest-123' } as { restaurant_id: string } | null,
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: mockSupabase,
}));

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => mockRestaurantContext,
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const createWrapper = () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return function Wrapper({ children }: { children: ReactNode }) {
    return React.createElement(QueryClientProvider, { client: queryClient }, children);
  };
};

describe('usePendingOutflowMutations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // The match runs in one database function. supabase/tests/84_bank_review.test.sql
  // has the tests of its rules: transfers, splits, excluded lines, notes,
  // categories with no entry, and a second match of either row.
  describe('confirmMatch', () => {
    const ids = { pendingOutflowId: 'outflow-123', bankTransactionId: 'bank-456' };

    async function confirm(result: { data: unknown; error: unknown }) {
      mockSupabase.rpc.mockResolvedValue(result);
      const hook = renderHook(() => usePendingOutflowMutations(), { wrapper: createWrapper() });
      await act(async () => {
        await hook.result.current.confirmMatch.mutateAsync(ids).catch(() => undefined);
      });
      return hook;
    }

    it('matches with one database call and no direct table write', async () => {
      await confirm({ data: { action: 'matched', categorized: true }, error: null });

      expect(mockSupabase.rpc).toHaveBeenCalledTimes(1);
      expect(mockSupabase.rpc).toHaveBeenCalledWith('confirm_pending_outflow_match', {
        p_pending_outflow_id: 'outflow-123',
        p_bank_transaction_id: 'bank-456',
        p_confirm_amount: false,
      });
      expect(mockSupabase.from).not.toHaveBeenCalled();
    });

    it.each([
      [true, 'Expense matched and cleared'],
      [false, 'Expense matched. Categorize the transaction on the Banking page.'],
    ])('shows the correct message when categorized is %s', async (categorized, message) => {
      await confirm({ data: { action: 'matched', categorized }, error: null });
      expect(toast.success).toHaveBeenCalledWith(message);
    });

    it.each([
      ['Cannot categorize a reconciled transaction', 'This transaction is reconciled. Reclassify it from the Banking page instead.'],
      ['The date 2026-01-10 is in a closed fiscal period', 'This transaction is in a closed fiscal period. Reopen the period before you match it.'],
      ['Transaction not found', 'Failed to confirm match: Transaction not found'],
    ])('maps the error "%s"', async (message, shown) => {
      const hook = await confirm({ data: null, error: new Error(message) });
      await waitFor(() => expect(hook.result.current.confirmMatch.isError).toBe(true));
      expect(toast.error).toHaveBeenCalledWith(shown);
      expect(toast.success).not.toHaveBeenCalled();
    });

    it('asks before it matches different amounts', async () => {
      await confirm({ data: { action: 'amount_differs', expense_amount: 500, bank_amount: 20 }, error: null });
      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      const [title, options] = vi.mocked(toast.warning).mock.calls[0];
      expect(title).toBe('The amounts differ');
      expect(options?.description).toBe('The expense is $500.00. The bank transaction is $20.00.');

      mockSupabase.rpc.mockResolvedValue({ data: { action: 'matched', categorized: true }, error: null });
      act(() => (options?.action as { onClick: () => void }).onClick());
      await waitFor(() => expect(mockSupabase.rpc).toHaveBeenLastCalledWith('confirm_pending_outflow_match', {
        p_pending_outflow_id: 'outflow-123', p_bank_transaction_id: 'bank-456', p_confirm_amount: true,
      }));
    });

    it('refreshes the ledger queries on success', async () => {
      const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      mockSupabase.rpc.mockResolvedValue({ data: { action: 'matched', categorized: true }, error: null });
      const { result } = renderHook(() => usePendingOutflowMutations(), {
        wrapper: ({ children }: { children: ReactNode }) =>
          React.createElement(QueryClientProvider, { client: queryClient }, children),
      });

      await act(async () => {
        await result.current.confirmMatch.mutateAsync(ids);
      });

      for (const key of ['pending-outflows', 'bank-transactions', 'pending-outflow-matches', 'income-statement', 'balance-sheet', 'chart-of-accounts']) {
        expect(invalidate).toHaveBeenCalledWith({ queryKey: [key] });
      }
    });
  });

  // unlinkMatch (plan task 8): the "Undo match" button on a cleared
  // PendingOutflowCard calls unlink_pending_outflow, invalidates the same
  // six query keys as confirmMatch, and maps category_kept to a toast.
  describe('unlinkMatch', () => {
    it('calls unlink_pending_outflow with the pending outflow id', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: { category_kept: false, status: 'pending' },
        error: null,
      });

      const { result } = renderHook(() => usePendingOutflowMutations(), { wrapper: createWrapper() });

      await act(async () => {
        await result.current.unlinkMatch.mutateAsync('po-123');
      });

      expect(mockSupabase.rpc).toHaveBeenCalledWith('unlink_pending_outflow', {
        p_pending_outflow_id: 'po-123',
      });
    });

    it('invalidates the same six query keys as confirmMatch', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: { category_kept: false, status: 'pending' },
        error: null,
      });

      const invalidateSpy = vi.spyOn(QueryClient.prototype, 'invalidateQueries');

      const { result } = renderHook(() => usePendingOutflowMutations(), { wrapper: createWrapper() });

      await act(async () => {
        await result.current.unlinkMatch.mutateAsync('po-123');
      });

      const invalidatedKeys = invalidateSpy.mock.calls.map((call) => call[0]?.queryKey);
      expect(invalidatedKeys).toContainEqual(['pending-outflows']);
      expect(invalidatedKeys).toContainEqual(['bank-transactions']);
      expect(invalidatedKeys).toContainEqual(['pending-outflow-matches']);
      expect(invalidatedKeys).toContainEqual(['income-statement']);
      expect(invalidatedKeys).toContainEqual(['balance-sheet']);
      expect(invalidatedKeys).toContainEqual(['chart-of-accounts']);

      invalidateSpy.mockRestore();
    });

    it('shows an informational toast when the RPC keeps the categorization', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: { category_kept: true, status: 'pending' },
        error: null,
      });

      const { result } = renderHook(() => usePendingOutflowMutations(), { wrapper: createWrapper() });

      await act(async () => {
        await result.current.unlinkMatch.mutateAsync('po-123');
      });

      expect(toast.info).toHaveBeenCalledWith(
        'Match undone. The transaction keeps its category.'
      );
      expect(toast.success).not.toHaveBeenCalled();
    });

    it('shows a success toast when the RPC reverts the categorization', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: { category_kept: false, status: 'pending' },
        error: null,
      });

      const { result } = renderHook(() => usePendingOutflowMutations(), { wrapper: createWrapper() });

      await act(async () => {
        await result.current.unlinkMatch.mutateAsync('po-123');
      });

      expect(toast.success).toHaveBeenCalledWith('Match undone');
      expect(toast.info).not.toHaveBeenCalled();
    });

    it('shows an error toast when the RPC fails', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: null,
        error: { message: 'boom' },
      });

      const { result } = renderHook(() => usePendingOutflowMutations(), { wrapper: createWrapper() });

      await act(async () => {
        try {
          await result.current.unlinkMatch.mutateAsync('po-123');
        } catch {
          // expected: the RPC rejects
        }
      });

      expect(toast.error).toHaveBeenCalledWith('Failed to undo match: boom');
    });
  });
});

describe('updatePendingOutflow', () => {
  it('refreshes the matches of the changed expense, and not the matches of each card', async () => {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const matches = (id?: string) => ['pending-outflow-matches', 'rest-123', id];
    const search = (id: string) => ['bank-transactions', 'rest-123', 'expense-match-lines', id, '', 50];
    const keys = [matches('e1'), matches('e2'), matches(), search('e1'), search('e2')];
    keys.forEach((key) => queryClient.setQueryData(key, []));
    const single = vi.fn().mockResolvedValue({ data: { id: 'e1', restaurant_id: 'rest-123' }, error: null });
    mockSupabase.from.mockReturnValue({ update: () => ({ eq: () => ({ select: () => ({ single }) }) }) });

    const { result } = renderHook(() => usePendingOutflowMutations(), {
      wrapper: ({ children }: { children: ReactNode }) =>
        React.createElement(QueryClientProvider, { client: queryClient }, children),
    });
    await act(() => result.current.updatePendingOutflow.mutateAsync({ id: 'e1', input: { amount: 20 } }));

    expect(keys.map((key) => queryClient.getQueryState(key)?.isInvalidated)).toEqual([true, false, true, true, false]);
  });
});
