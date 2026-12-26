import React, { ReactNode } from 'react';
import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCreateExpenseFromReceipt } from '@/hooks/useCreateExpenseFromReceipt';

const mockSupabase = vi.hoisted(() => ({
  rpc: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: mockSupabase,
}));

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children);
  const { result } = renderHook(() => useCreateExpenseFromReceipt(), { wrapper });
  return { result, invalidateSpy };
}

const input = {
  receiptId: 'receipt-1',
  vendorName: 'Sysco',
  amount: 412.8,
  issueDate: '2026-12-09',
  categoryId: 'cat-5100',
  paymentMethod: 'other' as const,
  referenceNumber: 'INV-42',
};

describe('useCreateExpenseFromReceipt', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls create_expense_from_receipt with the mapped arguments', async () => {
    mockSupabase.rpc.mockResolvedValue({ data: 'outflow-1', error: null });
    const { result } = setup();

    let returned: unknown;
    await act(async () => {
      returned = await result.current.mutateAsync(input);
    });

    expect(mockSupabase.rpc).toHaveBeenCalledWith('create_expense_from_receipt', {
      p_receipt_id: 'receipt-1',
      p_vendor_name: 'Sysco',
      p_amount: 412.8,
      p_issue_date: '2026-12-09',
      p_category_id: 'cat-5100',
      p_payment_method: 'other',
      p_reference_number: 'INV-42',
    });
    expect(returned).toBe('outflow-1');
  });

  it('invalidates the pending outflow match queries on success', async () => {
    mockSupabase.rpc.mockResolvedValue({ data: 'outflow-1', error: null });
    const { result, invalidateSpy } = setup();

    await act(async () => {
      await result.current.mutateAsync(input);
    });

    const keys = invalidateSpy.mock.calls.map((call) => call[0]?.queryKey?.[0]);
    expect(keys).toEqual(
      expect.arrayContaining([
        'pending-outflows',
        'bank-transactions',
        'pending-outflow-matches',
        'income-statement',
        'balance-sheet',
        'chart-of-accounts',
      ])
    );
  });

  it('passes the RPC error through and does not invalidate', async () => {
    const rpcError = { code: '23505', message: 'duplicate key value' };
    mockSupabase.rpc.mockResolvedValue({ data: null, error: rpcError });
    const { result, invalidateSpy } = setup();

    let caught: unknown;
    await act(async () => {
      try {
        await result.current.mutateAsync(input);
      } catch (error) {
        caught = error;
      }
    });

    expect(caught).toBe(rpcError);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });
});
