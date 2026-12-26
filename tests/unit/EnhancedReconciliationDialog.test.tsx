import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const h = vi.hoisted(() => ({
  accounts: [] as Record<string, unknown>[],
  detail: null as Record<string, unknown> | null,
  finish: vi.fn(), setCleared: vi.fn(), start: vi.fn(), cancel: vi.fn(),
}));
const mutation = (fn: ReturnType<typeof vi.fn>) => ({ mutate: fn, mutateAsync: fn, isPending: false });

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({ selectedRestaurant: { restaurant_id: 'r1', role: 'owner', restaurant: { timezone: 'UTC' } } }),
}));
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ hasCapability: () => true }) }));
vi.mock('@/hooks/useChartOfAccounts', () => ({ useChartOfAccounts: () => ({ accounts: [], loading: false }) }));
vi.mock('@/hooks/useBankReconciliations', () => ({
  useReconciliationAccounts: () => ({ data: h.accounts, isLoading: false, error: null }),
  useReconciliation: () => ({ data: h.detail, isLoading: false, error: null }),
  useBankPostingRoles: () => ({ data: { bank_interest_income: 'a1', bank_fees: 'a2' } }),
  useReconciliationMutations: () => ({
    start: mutation(h.start), setCleared: mutation(h.setCleared), finish: mutation(h.finish),
    cancel: mutation(h.cancel), setPostingRole: mutation(vi.fn()),
  }),
}));
// jsdom has no layout, so the virtual list shows each row.
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 52,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 52, size: 52 })),
    measureElement: () => undefined,
  }),
}));

import { EnhancedReconciliationDialog } from '@/components/banking/EnhancedReconciliationDialog';

const account = {
  connected_bank_id: 'b1', account_id: 'acct', institution_name: 'Test Bank', account_mask: '0001',
  account_name: 'Test Checking', is_card: false, problem: null, last_statement_date: '2024-12-31',
  last_end_balance: 500, in_progress_id: 'rec-1',
};
const line = (id: string, over: object = {}) => ({
  line_id: id, entry_id: `e-${id}`, entry_date: '2025-01-10', description: `Line ${id}`,
  reference_type: 'bank_transaction', amount: 25, state: 'uncleared', ...over,
});
const detail = (over: object = {}) => ({
  id: 'rec-1', status: 'in_progress', account_id: 'acct', account_name: 'Test Checking', is_card: false, statement_date: '2025-01-31',
  start_balance: 500, end_balance: 525, ledger_balance: 525, cleared_total: 0, uncleared_total: 25,
  interest_amount: 0, fee_amount: 0, start_change: 0, difference: 25, adjustment_count: 0,
  lines: [line('1')], ...over,
});
const open = async () => {
  render(<MemoryRouter><EnhancedReconciliationDialog isOpen onClose={vi.fn()} /></MemoryRouter>);
  await userEvent.click(screen.getByRole('button', { name: /continue/i }));
};

describe('EnhancedReconciliationDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.accounts = [account];
    h.detail = detail();
  });

  it('shows the server difference and does not permit a finish', async () => {
    await open();
    expect(screen.getByTestId('reconciliation-difference')).toHaveTextContent('$25.00');
    expect(screen.getByRole('button', { name: /finish/i })).toBeDisabled();
  });

  it('does not permit a finish with a difference of one cent', async () => {
    h.detail = detail({ difference: 0.01 });
    await open();
    expect(screen.getByRole('button', { name: /finish/i })).toBeDisabled();
  });

  it('permits a finish at 0.00, also when no line is cleared', async () => {
    h.detail = detail({ difference: 0 });
    await open();
    await userEvent.click(screen.getByRole('button', { name: /finish/i }));
    expect(h.finish).toHaveBeenCalledWith('rec-1');
  });

  it('sends the ledger line id when the user clears a line', async () => {
    await open();
    await userEvent.click(screen.getByRole('checkbox', { name: /line 1/i }));
    expect(h.setCleared).toHaveBeenCalledWith({ id: 'rec-1', lineIds: ['1'], cleared: true });
  });

  it('marks an old automatic adjustment', async () => {
    h.detail = detail({ adjustment_count: 1, lines: [line('1', { reference_type: 'reconciliation_adjustment' })] });
    await open();
    expect(screen.getByText('Automatic adjustment')).toBeInTheDocument();
  });

  it('warns when the start balance does not agree with the ledger', async () => {
    h.detail = detail({ start_change: -50 });
    await open();
    expect(screen.getByRole('alert')).toHaveTextContent(/-\$50\.00/);
  });

  it('lets the user save the details again, also before the account list has the new id', async () => {
    await open();
    h.accounts = [{ ...account, in_progress_id: null }];
    await userEvent.click(screen.getByRole('button', { name: /edit details/i }));
    await userEvent.click(screen.getByRole('button', { name: /save details/i }));
    expect(h.start).toHaveBeenCalledWith({ bankId: 'b1', accountId: 'acct', statementDate: '2025-01-31', endBalance: 525, interest: 0, fee: 0 });
  });

  it('explains that a bank needs its own ledger account', async () => {
    h.accounts = [{ ...account, problem: 'not_linked', in_progress_id: null }];
    render(<MemoryRouter><EnhancedReconciliationDialog isOpen onClose={vi.fn()} /></MemoryRouter>);
    await userEvent.click(screen.getByRole('combobox', { name: /account/i }));
    await userEvent.click(within(await screen.findByRole('listbox')).getByText(/test bank/i));
    expect(screen.getByRole('alert')).toHaveTextContent(/own ledger account/i);
    expect(screen.getByRole('button', { name: /^start$/i })).toBeDisabled();
  });

  it('starts an account whose bank connection is deleted', async () => {
    h.accounts = [
      { ...account, in_progress_id: null },
      { ...account, connected_bank_id: null, account_id: 'old-acct', institution_name: 'Old Savings', account_mask: null, in_progress_id: null },
    ];
    render(<MemoryRouter><EnhancedReconciliationDialog isOpen onClose={vi.fn()} /></MemoryRouter>);
    await userEvent.click(screen.getByRole('combobox', { name: /account/i }));
    await userEvent.click(within(await screen.findByRole('listbox')).getByText(/old savings/i));
    expect(screen.getByRole('combobox', { name: /account/i })).toHaveTextContent('Old Savings');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
