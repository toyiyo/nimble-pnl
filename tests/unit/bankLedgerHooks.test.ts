import React, { type ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import { useLinkBankLedgerAccount } from '@/hooks/useBankLedgerLinks';
import { useBankReviewMutations } from '@/hooks/useBankReview';
import { useBankTransferMutations, useOpenBankTransfers } from '@/hooks/useBankTransfers';
import { useBulkMarkAsTransfer } from '@/hooks/useBulkTransactionActions';
import { useMoveStatementUpload } from '@/hooks/useStatementUploads';
import { formatBankName } from '@/lib/bankAccountName';
import { BANK_LEDGER_QUERY_KEYS, invalidateBankLedgerQueries } from '@/lib/bankLedgerQueries';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

function run<T>(hook: () => T) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return renderHook(hook, {
    wrapper: ({ children }: { children: ReactNode }) => React.createElement(QueryClientProvider, { client }, children),
  }).result;
}

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockResolvedValue({ data: {}, error: null });
});

describe('bank ledger helpers', () => {
  it('formats a bank name', () => {
    expect(formatBankName('Test Bank', '0001')).toBe('Test Bank ••0001');
    expect(formatBankName('Test Bank', null)).toBe('Test Bank');
  });

  it('refreshes each ledger query', async () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    await invalidateBankLedgerQueries(client);
    expect(spy.mock.calls.map(([filter]) => filter?.queryKey?.[0])).toEqual([...BANK_LEDGER_QUERY_KEYS]);
  });

  it('does not run the owner repair preview again after each change', () => {
    expect(BANK_LEDGER_QUERY_KEYS).not.toContain('bank-feed-repair');
    expect(BANK_LEDGER_QUERY_KEYS).toEqual(expect.arrayContaining(['bank-feed-changes', 'journal-entries', 'cash-flow-metrics']));
  });
});

describe('bank ledger mutations', () => {
  it('links a new account', async () => {
    const result = run(() => useLinkBankLedgerAccount());
    await act(async () => {
      await result.current.mutateAsync({ bankId: 'b1', newAccount: { kind: 'credit_card', name: 'Test Card' } });
    });
    expect(rpc).toHaveBeenCalledWith('link_bank_ledger_account', {
      p_connected_bank_id: 'b1', p_account_id: undefined, p_new_account_kind: 'credit_card', p_new_account_name: 'Test Card',
    });
  });

  it('shows no success message when the other side is already there', async () => {
    rpc.mockResolvedValue({ data: { action: 'other_side_exists', other_side_id: 't2' }, error: null });
    const result = run(() => useBankTransferMutations());
    let answer: unknown;
    await act(async () => {
      answer = await result.current.createOneSided.mutateAsync({ transactionId: 't1', otherBankId: 'b2' });
    });
    expect(answer).toEqual({ action: 'other_side_exists', other_side_id: 't2' });
    expect(rpc).toHaveBeenCalledWith('create_one_sided_transfer', {
      p_transaction_id: 't1', p_counter_bank_id: 'b2', p_ignore_other_side: false,
    });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('undoes a transfer and an exclude', async () => {
    const transfers = run(() => useBankTransferMutations());
    const review = run(() => useBankReviewMutations());
    await act(async () => {
      await transfers.current.undo.mutateAsync({ transactionId: 't1', reason: 'Test' });
      await review.current.undoExclude.mutateAsync('t2');
    });
    expect(rpc).toHaveBeenCalledWith('undo_bank_transfer', { p_transaction_id: 't1', p_reason: 'Test' });
    expect(rpc).toHaveBeenCalledWith('undo_exclude_bank_transaction', { p_transaction_id: 't2' });
  });

  it.each([
    ['restored', 'success', 'The transaction is not excluded now'],
    ['joined', 'success', 'The transaction is the other side of a transfer'],
    ['needs_review', 'info', 'The transaction is in the review list'],
  ] as const)('tells the user the result "%s" of an undo', async (action, kind, title) => {
    rpc.mockResolvedValue({ data: { action }, error: null });
    const review = run(() => useBankReviewMutations());
    await act(async () => { await review.current.undoExclude.mutateAsync('t2'); });
    expect(vi.mocked(toast[kind]).mock.calls[0][0]).toBe(title);
  });

  it('shows the database error', async () => {
    rpc.mockResolvedValue({ data: null, error: new Error('A line in a closed month') });
    const result = run(() => useMoveStatementUpload());
    await act(async () => {
      await result.current.mutateAsync({ uploadId: 'u1', bankId: 'b1', token: 'k1' }).catch(() => undefined);
    });
    expect(toast.error).toHaveBeenCalledWith('The upload did not move', { description: 'A line in a closed month' });
  });

  it('records a bulk transfer only for two transactions', async () => {
    const result = run(() => useBulkMarkAsTransfer());
    act(() => result.current.mutate({ transactionIds: ['a', 'b', 'c'] }));
    expect(rpc).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Select two transactions', expect.anything());

    act(() => result.current.mutate({ transactionIds: ['a', 'b'] }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('accept_bank_transfer', {
      p_transaction_id_1: 'a', p_transaction_id_2: 'b',
    }));
  });

  it('raises a load error', async () => {
    rpc.mockResolvedValue({ data: null, error: new Error('no') });
    const result = run(() => useOpenBankTransfers('r1'));
    await waitFor(() => expect(result.current.isError).toBe(true));
  });
});
