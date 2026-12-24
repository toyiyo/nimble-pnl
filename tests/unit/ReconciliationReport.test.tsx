import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const h = vi.hoisted(() => ({ role: 'owner', changes: [] as Record<string, unknown>[], undo: vi.fn() }));
vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({ selectedRestaurant: { restaurant_id: 'r1', role: h.role } }),
}));
vi.mock('@/components/banking/MonthClosePanel', () => ({ MonthClosePanel: () => null }));
const report = {
  id: 'rec-1', account_id: 'acct', statement_date: '2025-01-31', end_balance: 1295, status: 'completed',
  completed_at: '2025-02-02T12:00:00Z', undo_reason: null, account_name: 'Test Checking',
};
vi.mock('@/hooks/useBankReconciliations', () => ({
  useReconciliationReports: () => ({ data: [report], isLoading: false, error: null }),
  useReconciliationChanges: () => ({ data: h.changes, isLoading: false, error: null }),
  useReconciliation: (id: string | null) => ({
    isLoading: false, error: null,
    data: id ? {
      ...report, is_card: false, start_balance: 1000, ledger_balance: 1255, cleared_total: 295, uncleared_total: -40,
      interest_amount: 5, fee_amount: 10, difference: 0, start_change: 0, adjustment_count: 0, completed_by_name: 'Test Owner',
      lines: [
        { line_id: 'l1', entry_date: '2025-01-05', description: 'Deposit', amount: 300, state: 'cleared', reference_type: 'x' },
        { line_id: 'l2', entry_date: '2025-01-30', description: 'Outstanding check', amount: -40, state: 'uncleared', reference_type: 'x' },
      ],
    } : null,
  }),
  useReconciliationMutations: () => ({ undo: { mutateAsync: h.undo, isPending: false } }),
}));

// jsdom has no layout, so the virtual list shows each row.
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 64,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 64, size: 64 })),
    measureElement: () => undefined,
  }),
}));

import { ReconciliationReport } from '@/components/banking/ReconciliationReport';

describe('ReconciliationReport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.role = 'owner';
    h.changes = [];
  });
  const openReport = () => userEvent.click(screen.getByRole('button', { name: /view report.*test checking/i }));

  it('shows the saved report with the open lines and the user', async () => {
    render(<ReconciliationReport />);
    await openReport();
    expect(screen.getByText('Outstanding check')).toBeInTheDocument();
    expect(screen.getByText(/Test Owner/)).toBeInTheDocument();
  });

  it('warns about a reconciled line that changed', () => {
    h.changes = [{
      reconciliation_id: 'rec-1', account_id: 'acct', statement_date: '2025-01-31', entry_date: '2025-01-05',
      description: 'Deposit', cleared_amount: 300, current_amount: 250, balance_effect: -50,
    }];
    render(<ReconciliationReport />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Deposit.*\$300\.00.*\$250\.00/);
  });

  it('lets an owner undo with a reason', async () => {
    render(<ReconciliationReport />);
    await openReport();
    await userEvent.click(screen.getByRole('button', { name: /^undo reconciliation/i }));
    const confirm = screen.getByRole('button', { name: /confirm undo/i });
    expect(confirm).toBeDisabled();
    await userEvent.type(screen.getByRole('textbox', { name: /reason/i }), 'Wrong statement');
    await userEvent.click(confirm);
    expect(h.undo).toHaveBeenCalledWith({ id: 'rec-1', reason: 'Wrong statement' });
  });

  it('shows no undo to a manager', async () => {
    h.role = 'manager';
    render(<ReconciliationReport />);
    await openReport();
    expect(screen.queryByRole('button', { name: /undo/i })).toBeNull();
  });
});
