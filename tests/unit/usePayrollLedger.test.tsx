import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { parseGustoJournal } from '@/lib/payrollImport/gustoJournal';
import { useImportPayroll, useMatchPayrollWithdrawal, usePayrollImports } from '@/hooks/usePayrollLedger';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));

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
      p_restaurant_id: 'r1', p_payroll: payroll, p_expected_revision: null, p_dry_run: true,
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
    expect(rpc).toHaveBeenCalledWith('get_payroll_imports', { p_restaurant_id: 'r1' });
  });
});
