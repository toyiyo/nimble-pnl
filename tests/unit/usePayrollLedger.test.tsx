import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { parsePayrollJournal } from '@/lib/payrollImport/payrollJournal';
import {
  useImportPayroll,
  useLastPayrollProvider,
  useMatchPayrollWithdrawal,
  useDeletePayrollDepartment,
  useOldPayrollLines,
  usePayrollAccrual,
  usePayrollDepartments,
  usePayrollImports,
  usePayrollWithdrawals,
  usePostPayrollAccrual,
  useReversePayrollAccrual,
  useReversePayrollImport,
  useSavePayrollDepartment,
  useSetupPayrollAccounts,
  useUnmatchPayrollWithdrawal,
} from '@/hooks/usePayrollLedger';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));

const parseGustoJournal = (text: string) => parsePayrollJournal(text, { provider: 'gusto' });
const CSV = readFileSync(path.resolve(__dirname, '../fixtures/gusto-payroll-journal.csv'), 'utf8');

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { wrapper, invalidate };
}

beforeEach(() => rpc.mockReset());

describe('usePayrollLedger', () => {
  it('sends department totals only, with no private value', async () => {
    rpc.mockResolvedValue({ data: { action: 'new' }, error: null });
    const { wrapper } = setup();
    const { result } = renderHook(() => useImportPayroll('r1'), { wrapper });
    const [payroll] = parseGustoJournal(CSV).payrolls;
    await act(async () => { await result.current.mutateAsync({ payroll, dryRun: true }); });
    expect(rpc).toHaveBeenCalledWith('import_payroll', {
      p_restaurant_id: 'r1', p_payroll: payroll, p_expected_revision: null, p_dry_run: true, p_new_import_id: null,
    });
    expect(JSON.stringify(rpc.mock.calls)).not.toMatch(
      /quill|zelda|fennimore|otto|brambleby|invented|000-00|xxxx|gusto-payroll-journal/i,
    );
  });

  it('sends the revision that the user confirmed, and refreshes after a write', async () => {
    rpc.mockResolvedValue({ data: { action: 'replaced' }, error: null });
    const { wrapper, invalidate } = setup();
    const { result } = renderHook(() => useImportPayroll('r1'), { wrapper });
    const [payroll] = parseGustoJournal(CSV).payrolls;
    await act(async () => { await result.current.mutateAsync({ payroll, expectedRevision: 3 }); });
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_expected_revision: 3, p_dry_run: false });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['payroll-ledger', 'r1'] });
  });

  it('does not refresh after a preview', async () => {
    rpc.mockResolvedValue({ data: { action: 'new' }, error: null });
    const { wrapper, invalidate } = setup();
    const { result } = renderHook(() => useImportPayroll('r1'), { wrapper });
    await act(async () => { await result.current.mutateAsync({ payroll: parseGustoJournal(CSV).payrolls[0], dryRun: true }); });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('passes the server error to the caller', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'closed', code: 'LG002' } });
    const { wrapper } = setup();
    const { result } = renderHook(() => useMatchPayrollWithdrawal('r1'), { wrapper });
    await expect(result.current.mutateAsync({ bankTransactionId: 'b1', allocations: [] })).rejects.toMatchObject({ code: 'LG002' });
  });

  it('reads the payroll list, and waits for a restaurant', async () => {
    rpc.mockResolvedValue({ data: [{ id: 'p1', net_pay_open: 5 }], error: null });
    const { wrapper } = setup();
    renderHook(() => usePayrollImports(null), { wrapper });
    expect(rpc).not.toHaveBeenCalled();
    const { result } = renderHook(() => usePayrollImports('r1'), { wrapper });
    await waitFor(() => expect(result.current.data).toHaveLength(1));
    expect(rpc).toHaveBeenCalledWith('get_payroll_imports', { p_restaurant_id: 'r1', p_limit: 50 });
  });

  it('refreshes the reports and the bank lines after each write', async () => {
    rpc.mockResolvedValue({ data: 1, error: null });
    const { wrapper, invalidate } = setup();
    const { result } = renderHook(() => ({
      setup: useSetupPayrollAccounts('r1'), undo: useReversePayrollImport('r1'), match: useMatchPayrollWithdrawal('r1'),
      unmatch: useUnmatchPayrollWithdrawal('r1'), post: usePostPayrollAccrual('r1'), reverse: useReversePayrollAccrual('r1'),
      save: useSavePayrollDepartment('r1'), remove: useDeletePayrollDepartment('r1'),
    }), { wrapper });
    const allocations = [{ payroll_import_id: 'p1', kind: 'paper_checks' as const, amount: 5 }];
    const departments = [{ department: 'Kitchen', wages: 8, employer_taxes: 1 }];
    const calls: [() => Promise<unknown>, string, Record<string, unknown>][] = [
      [() => result.current.setup.mutateAsync(undefined), 'setup_payroll_accounts', { p_restaurant_id: 'r1' }],
      [() => result.current.undo.mutateAsync({ importId: 'p1', reason: 'x', date: '2026-05-01' }), 'reverse_payroll_import',
        { p_import_id: 'p1', p_reason: 'x', p_reversal_date: '2026-05-01' }],
      [() => result.current.match.mutateAsync({ bankTransactionId: 'b1', allocations }), 'match_payroll_bank_transaction',
        { p_bank_transaction_id: 'b1', p_allocations: allocations }],
      [() => result.current.unmatch.mutateAsync({ bankTransactionId: 'b1', reason: 'x' }), 'unmatch_payroll_bank_transaction',
        { p_bank_transaction_id: 'b1', p_reason: 'x' }],
      [() => result.current.post.mutateAsync({ month: '2026-03-01', departments, estimate: [] }), 'post_payroll_accrual',
        { p_restaurant_id: 'r1', p_month: '2026-03-01', p_departments: departments, p_estimate: [] }],
      [() => result.current.reverse.mutateAsync({ month: '2026-03-01', reason: 'x' }), 'reverse_payroll_accrual',
        { p_restaurant_id: 'r1', p_month: '2026-03-01', p_reason: 'x' }],
    ];
    calls.push(
      [() => result.current.save.mutateAsync({ name: 'Bar', wages_account_id: 'a1', is_private: true }), 'save_payroll_department',
        { p_restaurant_id: 'r1', p_name: 'Bar', p_wages_account_id: 'a1', p_is_private: true }],
      [() => result.current.remove.mutateAsync({ name: 'Bar' }), 'delete_payroll_department', { p_restaurant_id: 'r1', p_name: 'Bar' }],
    );
    for (const [run, name, args] of calls) {
      rpc.mockClear();
      invalidate.mockClear();
      await act(async () => { await run(); });
      expect(rpc).toHaveBeenCalledWith(name, args);
      const keys = invalidate.mock.calls.map(([filter]) => filter?.queryKey?.[0]);
      expect(keys).toEqual(expect.arrayContaining([
        'payroll-ledger', 'bank-transactions', 'bank-transaction-splits', 'income-statement', 'balance-sheet',
      ]));
    }
  });

  it('reads the last provider from the database, and null when there is none', async () => {
    rpc.mockResolvedValue({ data: [{ provider: 'other', provider_name: 'Blue Harbor Pay' }], error: null });
    const { wrapper } = setup();
    const { result } = renderHook(() => useLastPayrollProvider('r1'), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual({ provider: 'other', provider_name: 'Blue Harbor Pay' }));
    expect(rpc).toHaveBeenCalledWith('get_last_payroll_provider', { p_restaurant_id: 'r1' });
    rpc.mockResolvedValue({ data: [], error: null });
    const empty = renderHook(() => useLastPayrollProvider('r2'), { wrapper });
    await waitFor(() => expect(empty.result.current.data).toBeNull());
  });

  it('asks for all bank lines only when the user wants them', async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    const { wrapper } = setup();
    renderHook(() => usePayrollWithdrawals('r1', 'p1', true), { wrapper });
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('suggest_payroll_withdrawals', { p_import_id: 'p1', p_show_all: true }));
  });

  it('calls the read function of each query', async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    const { wrapper } = setup();
    renderHook(() => {
      usePayrollWithdrawals('r1', 'p1');
      usePayrollAccrual('r1', '2026-03-01');
      useOldPayrollLines('r1');
      usePayrollDepartments('r1');
    }, { wrapper });
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(4));
    expect(rpc).toHaveBeenCalledWith('suggest_payroll_withdrawals', { p_import_id: 'p1' });
    expect(rpc).toHaveBeenCalledWith('get_payroll_accrual', { p_restaurant_id: 'r1', p_month: '2026-03-01' });
    expect(rpc).toHaveBeenCalledWith('get_payroll_departments', { p_restaurant_id: 'r1' });
    expect(rpc).toHaveBeenCalledWith('report_old_payroll_lines', { p_restaurant_id: 'r1' });
  });
});
