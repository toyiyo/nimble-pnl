import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAssetLedger, useBankLineSearch, useDisposalWarnings, useResolveDisposal } from '@/hooks/useAssetLedger';
import { useLedgerAccountOptions } from '@/hooks/useLedgerAccountOptions';
import { useLoans } from '@/hooks/useLoans';
import { useMonthlyEntries, useUndoMonthlyEntry } from '@/hooks/useMonthlyEntries';

const { rpc, from, toast } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), toast: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc, from } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/hooks/useChartOfAccounts', () => ({ useChartOfAccounts: () => ({ accounts: [], loading: false }) }));

type Result = { data: unknown; error: unknown };

/** A query builder that returns itself for each filter and resolves to the result. */
function builder(result: Result) {
  const chain: Record<string, unknown> = { then: (ok: (r: Result) => unknown) => Promise.resolve(result).then(ok) };
  for (const name of ['select', 'eq', 'order', 'range', 'single', 'maybeSingle']) chain[name] = vi.fn(() => chain);
  return chain;
}

function render<T>(hook: () => T) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { ...renderHook(hook, { wrapper }), invalidate };
}

let results: Record<string, Result>;
beforeEach(() => {
  vi.clearAllMocks();
  results = {};
  rpc.mockImplementation((name: string) => builder(results[name] ?? { data: [], error: null }));
  from.mockImplementation(() => builder({ data: null, error: null }));
});

describe('useLoans', () => {
  it('uses a different function to undo a payment and a draw', async () => {
    const { result } = render(() => useLoans('r1'));
    await act(() => result.current.undoActivity.mutateAsync({ activity: { activity_id: 'p1', kind: 'payment' } }));
    expect(rpc).toHaveBeenCalledWith('void_loan_payment', expect.objectContaining({ p_payment_id: 'p1' }));
    await act(() => result.current.undoActivity.mutateAsync({ activity: { activity_id: 'd1', kind: 'draw' }, reversalDate: '2026-04-01' }));
    expect(rpc).toHaveBeenCalledWith('void_loan_disbursement', expect.objectContaining({ p_disbursement_id: 'd1', p_reversal_date: '2026-04-01' }));
  });

  it('refreshes the loans and the reports after a payment', async () => {
    const { result, invalidate } = render(() => useLoans('r1'));
    await act(() => result.current.recordPayment.mutateAsync({
      loanId: 'l1', transactionId: 't1', interest: 5, principal: 95, fees: 0, escrow: 0, statementBalance: null,
    }));
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey?.[0]);
    expect(keys).toEqual(expect.arrayContaining(['loans', 'loan-payment-candidates', 'balance-sheet', 'income-statement']));
  });

  it('shows the database message when a post fails', async () => {
    results.record_loan_payment = { data: null, error: new Error('The date 2026-01-31 is in a closed fiscal period') };
    const { result } = render(() => useLoans('r1'));
    await act(async () => {
      await expect(result.current.recordPayment.mutateAsync({
        loanId: 'l1', transactionId: 't1', interest: 5, principal: 95, fees: 0, escrow: 0, statementBalance: null,
      })).rejects.toThrow('closed fiscal period');
    });
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'The date 2026-01-31 is in a closed fiscal period' }));
  });
});

describe('useAssetLedger', () => {
  it('keeps the note of the bank line when it moves the category', async () => {
    from.mockImplementation(() => builder({ data: { notes: 'My note' }, error: null }));
    const { result } = render(() => useAssetLedger('r1'));
    await act(() => result.current.moveToAccount.mutateAsync({ transactionId: 't1', accountId: 'a1' }));
    expect(rpc).toHaveBeenCalledWith('categorize_bank_transaction', { p_transaction_id: 't1', p_category_id: 'a1', p_description: 'My note' });
  });

  it('searches the bank lines in the database', async () => {
    const { result } = render(() => useBankLineSearch('r1', { direction: 'out', search: 'oven', amount: 500, accountId: 'a1' }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(rpc).toHaveBeenCalledWith('search_bank_lines', {
      p_restaurant_id: 'r1', p_direction: 'out', p_search: 'oven', p_amount: 500, p_account_id: 'a1',
    });
  });
});

describe('disposals', () => {
  it('asks only for the disposals with no entry', async () => {
    const list = builder({ data: [{ asset_id: 'a1' }], error: null });
    rpc.mockReturnValue(list);
    const { result } = render(() => useDisposalWarnings('r1'));
    await waitFor(() => expect(result.current.data).toEqual([{ asset_id: 'a1' }]));
    expect(list.eq).toHaveBeenCalledWith('needs_disposal_entry', true);
  });

  it('links the journal entry', async () => {
    const { result } = render(() => useResolveDisposal());
    await act(() => result.current.mutateAsync({ assetId: 'a1', entryId: 'e1' }));
    expect(rpc).toHaveBeenCalledWith('resolve_asset_disposal', { p_asset_id: 'a1', p_entry_id: 'e1' });
  });
});

describe('useMonthlyEntries', () => {
  it('names the closed items when the user selects a different date', async () => {
    results.get_monthly_entries = { data: [{ item_id: 'i1', status: 'closed' }, { item_id: 'i2', status: 'not_ready' }], error: null };
    results.run_monthly_entries = { data: [{ item_name: 'Oven', status: 'posted', message: null }], error: null };
    const { result } = render(() => useMonthlyEntries('r1'));
    await act(() => result.current.runMonth.mutateAsync({ month: '2026-03-01', entryDate: '2026-04-30' }));
    expect(rpc).toHaveBeenCalledWith('run_monthly_entries', {
      p_restaurant_id: 'r1', p_month: '2026-03-01', p_items: ['i1'], p_entry_date: '2026-04-30',
    });
  });

  it('fails with the reason when nothing posts', async () => {
    results.run_monthly_entries = { data: [{ item_name: 'Oven', status: 'closed', message: 'This month is closed' }], error: null };
    const { result } = render(() => useMonthlyEntries('r1'));
    await act(async () => {
      await expect(result.current.runMonth.mutateAsync({ month: '2026-03-01' })).rejects.toThrow('Oven: This month is closed');
    });
  });

  it('sends the item and the month to the undo function', async () => {
    const { result } = render(() => useUndoMonthlyEntry());
    await act(() => result.current.mutateAsync({ itemType: 'schedule', itemId: 's1', month: '2026-03-01' }));
    expect(rpc).toHaveBeenCalledWith('undo_monthly_entry', expect.objectContaining({ p_item_type: 'schedule', p_item_id: 's1', p_month: '2026-03-01' }));
  });
});

describe('useLedgerAccountOptions', () => {
  it('gives the account of a role', async () => {
    from.mockImplementation(() => builder({ data: [{ role: 'loan_interest', account_id: 'a9' }], error: null }));
    const { result } = render(() => useLedgerAccountOptions('r1'));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.accountForRole('loan_interest')).toBe('a9');
    expect(result.current.accountForRole('amortization_expense')).toBeUndefined();
  });
});
