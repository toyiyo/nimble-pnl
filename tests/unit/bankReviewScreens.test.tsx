import React, { type ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BankLedgerRepairDialog } from '@/components/banking/BankLedgerRepairDialog';
import { BankReviewPanel } from '@/components/banking/BankReviewPanel';
import { ExcludeTransactionDialog } from '@/components/banking/ExcludeTransactionDialog';
import { MoveStatementUploadsDialog } from '@/components/banking/MoveStatementUploadsDialog';
import { groupDuplicateLines, type DuplicateLine } from '@/hooks/useBankReview';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));
vi.mock('@/components/banking/StatementAccountSelect', () => ({
  StatementAccountSelect: ({ onChange }: { onChange: (id: string) => void }) => (
    <button type="button" onClick={() => onChange('b1')}>Choose b1</button>
  ),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

let results: Record<string, { data: unknown; error: unknown }>;

function show(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const duplicate = (id: string, group = 'g1'): DuplicateLine => ({
  group_key: group,
  bank_transaction_id: id,
  bank_name: 'Test Bank',
  entry_date: '2026-03-09',
  amount: -44,
  description: `Line ${id}`,
  is_categorized: false,
  source: null,
});

const preview = {
  token: 'token-1',
  move_count: 2,
  closed_month_count: 1,
  review_count: 0,
  moves: [{ bank_name: 'Test Bank', account_mask: '0001', from_name: 'Cash', to_name: 'Test Checking', line_count: 2, amount: -80 }],
  not_moved: [{ journal_entry_id: 'e1', entry_date: '2026-01-10', description: 'Old line', amount: -7, status: 'closed_month' }],
};

beforeEach(() => {
  results = {
    suggest_bank_transfers: { data: [], error: null },
    get_open_bank_transfers: { data: [], error: null },
    get_possible_duplicate_bank_lines: { data: [], error: null },
    get_bank_feed_changes: { data: { total: 0, rows: [] }, error: null },
    get_old_pending_bank_lines: { data: [], error: null },
    preview_bank_ledger_repair: { data: preview, error: null },
  };
  rpc.mockReset();
  rpc.mockImplementation((name: string) => Promise.resolve(results[name] ?? { data: {}, error: null }));
});

describe('groupDuplicateLines', () => {
  it('keeps the groups and drops a group that the row limit cut to one line', () => {
    const groups = groupDuplicateLines([duplicate('a'), duplicate('b'), duplicate('c', 'g2')]);
    expect(groups.map((group) => group.map((line) => line.bank_transaction_id))).toEqual([['a', 'b']]);
  });
});

describe('BankReviewPanel', () => {
  it('shows nothing when there is nothing to review', async () => {
    const { container } = show(<BankReviewPanel restaurantId="r1" />);
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(5));
    await waitFor(() => expect(container.querySelector('.mb-6')?.childElementCount).toBe(0));
  });

  it('accepts a suggested transfer', async () => {
    results.suggest_bank_transfers.data = [{
      outflow_id: 'o1', outflow_bank: 'Checking', outflow_date: '2026-03-05', outflow_description: 'Out',
      inflow_id: 'i1', inflow_bank: 'Savings', inflow_date: '2026-03-07', inflow_description: 'In',
      amount: 500, days_apart: 2, other_choices: 0,
    }];
    show(<BankReviewPanel restaurantId="r1" />);
    fireEvent.click(await screen.findByRole('button', { name: /accept the transfer/i }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('accept_bank_transfer', {
      p_transaction_id_1: 'o1', p_transaction_id_2: 'i1',
    }));
  });

  it('keeps all lines of a duplicate group when the user says so', async () => {
    results.get_possible_duplicate_bank_lines.data = [duplicate('a'), duplicate('b')];
    show(<BankReviewPanel restaurantId="r1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Keep all' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('dismiss_duplicate_bank_lines', { p_transaction_ids: ['a', 'b'] }));
  });

  it('shows an error when the suggestions do not load', async () => {
    results.suggest_bank_transfers = { data: null, error: new Error('no') };
    show(<BankReviewPanel restaurantId="r1" />);
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});

describe('ExcludeTransactionDialog', () => {
  it('needs a reason', () => {
    show(<ExcludeTransactionDialog transaction={{ id: 't1', description: 'Line' }} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Exclude' })).toHaveProperty('disabled', true);
  });

  it('sends the reason', async () => {
    show(<ExcludeTransactionDialog transaction={{ id: 't1', description: 'Line' }} defaultReason="Duplicate" onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Exclude' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('exclude_bank_transaction', {
      p_transaction_id: 't1', p_reason: 'Duplicate',
    }));
  });
});

describe('BankLedgerRepairDialog', () => {
  it('moves nothing until the owner confirms the report', async () => {
    show(<BankLedgerRepairDialog restaurantId="r1" isOwner onClose={vi.fn()} />);
    const button = await screen.findByRole('button', { name: 'Move 2 transactions' });
    expect(button).toHaveProperty('disabled', true);
    expect(screen.getByText(/The month is closed/)).toBeTruthy();

    results.apply_bank_ledger_repair = { data: { moved: 1, remaining: 1, next_token: 'token-2' }, error: null };
    rpc.mockImplementation((name: string, args: { p_preview_token?: string }) =>
      Promise.resolve(args.p_preview_token === 'token-2'
        ? { data: { moved: 1, remaining: 0, next_token: '' }, error: null }
        : results[name]));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('apply_bank_ledger_repair', {
      p_restaurant_id: 'r1', p_preview_token: 'token-1', p_confirm: true,
    }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('apply_bank_ledger_repair', {
      p_restaurant_id: 'r1', p_preview_token: 'token-2', p_confirm: true,
    }));
  });

  it('shows only the report to a user who is not the owner', async () => {
    show(<BankLedgerRepairDialog restaurantId="r1" isOwner={false} onClose={vi.fn()} />);
    expect(await screen.findByText('Only the owner can move these transactions.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Move/ })).toBeNull();
  });
});

describe('old transfer accounts', () => {
  const clearing = {
    token: 'c1', pair_count: 1, pair_total: 300, single_count: 1, closed_month_count: 0, review_count: 0,
    accounts: [{ account_code: '1050', account_name: 'Old transfers', is_active: true, balance: 45 }],
    rows: [{ journal_entry_id: 'e1', bank_name: 'Test Bank', entry_date: '2026-03-08', description: 'Move', amount: -300, status: 'pair' }],
  };

  it('does not load for a user who is not the owner', async () => {
    show(<BankReviewPanel restaurantId="r1" />);
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(5));
    expect(rpc).not.toHaveBeenCalledWith('preview_transfer_clearing_repair', expect.anything());
  });

  it('shows the list and the total, and runs only after the confirm', async () => {
    results.preview_transfer_clearing_repair = { data: clearing, error: null };
    results.apply_transfer_clearing_repair = { data: { moved: 1, remaining: 0, next_token: '' }, error: null };
    show(<BankReviewPanel restaurantId="r1" isOwner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check' }));
    expect(screen.getByText('1 transfers, total $300.00')).toBeTruthy();

    const button = screen.getByRole('button', { name: 'Record 1 transfers' });
    expect(button).toHaveProperty('disabled', true);
    expect(rpc).not.toHaveBeenCalledWith('apply_transfer_clearing_repair', expect.anything());

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('apply_transfer_clearing_repair', {
      p_restaurant_id: 'r1', p_preview_token: 'c1', p_confirm: true,
    }));
  });
});

describe('MoveStatementUploadsDialog', () => {
  const line = { bank_transaction_id: 't1', transaction_date: '2026-03-10', description: 'Old line', amount: -41, problem: 'The month is closed' };
  const open = async (problems: unknown[]) => {
    results.get_shared_statement_uploads = { data: [{ upload_id: 'u1', file_name: 'a.pdf', bank_name: 'Test Bank', line_count: 2 }], error: null };
    results.move_statement_upload = { data: { action: 'preview', line_count: 2, total: -81, problems, token: 'k1' }, error: null };
    show(<MoveStatementUploadsDialog restaurantId="r1" onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Choose b1' }));
  };

  it('shows the preview and sends its token', async () => {
    await open([]);
    expect(await screen.findByText(/2 transactions move, net/)).toBeInTheDocument();
    expect(rpc).toHaveBeenLastCalledWith('move_statement_upload', { p_upload_id: 'u1', p_bank_id: 'b1' });
    fireEvent.click(screen.getByRole('button', { name: 'Move 2 transactions' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('move_statement_upload', {
      p_upload_id: 'u1', p_bank_id: 'b1', p_confirm: true, p_preview_token: 'k1',
    }));
  });

  it('lists the lines that stop the move and gives no button', async () => {
    await open([line]);
    expect(await screen.findByText(/Old line/)).toHaveTextContent('The month is closed');
    expect(screen.queryByRole('button', { name: /^Move/ })).not.toBeInTheDocument();
  });
});
