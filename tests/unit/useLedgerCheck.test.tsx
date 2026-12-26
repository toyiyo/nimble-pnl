import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, renderHook, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mocks.rpc } }));

import { useLedgerCheck } from '@/hooks/useLedgerCheck';
import { LedgerCheckDialog } from '@/components/accounting/LedgerCheckDialog';

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

const checkRow = (n: number, over: Record<string, unknown> = {}) => ({
  issue: 'no_entry', bank_transaction_id: `txn-${n}`, journal_entry_id: null,
  entry_date: '2026-03-05', amount: -10, description: `Test line ${n}`, ...over,
});

function mockRpc(check: unknown[], preview: unknown[] = []) {
  mocks.rpc.mockImplementation((name: string) => name === 'get_ledger_check'
    ? { range: (from: number, to: number) => Promise.resolve({ data: check.slice(from, to + 1), error: null }) }
    : Promise.resolve({ data: preview, error: null }));
}

describe('useLedgerCheck', () => {
  beforeEach(() => vi.clearAllMocks());

  it('joins the report with the repair preview, and never confirms a repair', async () => {
    mockRpc(
      [checkRow(1), checkRow(2, { issue: 'bank_line_gone', bank_transaction_id: null, journal_entry_id: 'je-2' })],
      [{ bank_transaction_id: 'txn-1', journal_entry_id: null, action: 'post' },
       { bank_transaction_id: null, journal_entry_id: 'je-2', action: 'reverse' }],
    );
    const { result } = renderHook(() => useLedgerCheck('rest-1', true), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data?.map((r) => r.action)).toEqual(['post', 'reverse']);
    const calls = mocks.rpc.mock.calls.filter(([name]) => name === 'repair_ledger');
    expect(calls).toHaveLength(1);
    expect(calls[0][1].p_confirm).toBe(false);
  });

  it('sends a maximum of 500 rows to the preview', async () => {
    mockRpc(Array.from({ length: 600 }, (_, i) => checkRow(i)));
    const { result } = renderHook(() => useLedgerCheck('rest-1', true), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(mocks.rpc.mock.calls[1][1].p_rows).toHaveLength(500);
    expect(result.current.data).toHaveLength(600);
    expect(result.current.data?.[599].action).toBeNull();
  });

  it('reads each page of a long report', async () => {
    mockRpc(Array.from({ length: 1200 }, (_, i) => checkRow(i)));
    const { result } = renderHook(() => useLedgerCheck('rest-1', true), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toHaveLength(1200);
  });

  it('does not call the preview when the report is empty', async () => {
    mockRpc([]);
    const { result } = renderHook(() => useLedgerCheck('rest-1', true), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
});

describe('LedgerCheckDialog', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads the ledger only after the owner opens it, and shows the empty state', async () => {
    mockRpc([]);
    render(<LedgerCheckDialog restaurantId="rest-1" />, { wrapper });
    expect(mocks.rpc).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Check ledger' }));
    expect(await screen.findByText('No faults found')).toBeInTheDocument();
  });

  it('shows the count of each fault', async () => {
    mockRpc([checkRow(1), checkRow(2), checkRow(3, { issue: 'not_balanced' })], []);
    render(<LedgerCheckDialog restaurantId="rest-1" />, { wrapper });
    fireEvent.click(screen.getByRole('button', { name: 'Check ledger' }));

    expect(await screen.findByText('Categorized, but no ledger entry')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('Debits and credits differ')).toBeInTheDocument();
  });

  it('shows an error', async () => {
    mocks.rpc.mockReturnValue({ range: () => Promise.resolve({ data: null, error: new Error('Unauthorized') }) });
    render(<LedgerCheckDialog restaurantId="rest-1" />, { wrapper });
    fireEvent.click(screen.getByRole('button', { name: 'Check ledger' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The ledger check failed');
  });
});
