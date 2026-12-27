import React, { type ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { nextStep } from '@/components/banking/BankFeedChangesSection';
import { BankReviewPanel } from '@/components/banking/BankReviewPanel';
import type { BankFeedChange, BankFeedReason } from '@/hooks/useBankFeed';

const rpc = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));
vi.mock('sonner', () => ({ toast }));

let results: Record<string, { data: unknown; error: unknown }>;

const change = (o: Partial<BankFeedChange> = {}): BankFeedChange => ({
  bank_transaction_id: 't1', entry_date: '2026-03-05', description: 'Test line', bank_name: 'Test Bank',
  amount: -100, new_amount: -120, step: 'amount', reason: null, detail: null, can_accept: true, ...o,
});
const setChanges = (...rows: BankFeedChange[]) => {
  results.get_bank_feed_changes = { data: { total: rows.length, rows }, error: null };
};
function show(props: { isOwner?: boolean; canEdit?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const panel: ReactNode = <BankReviewPanel restaurantId="r1" isOwner canEdit {...props} />;
  return render(<QueryClientProvider client={client}>{panel}</QueryClientProvider>);
}
const preview = {
  token: 'p1', total: 6, amount_count: 2, void_count: 1, status_count: 0, review_count: 3,
  rows: [{ bank_transaction_id: 't9', entry_date: '2026-03-05', description: 'Old line', bank_name: 'Test Bank',
    amount: -70, new_amount: -84, result: 'amount' }],
};

beforeEach(() => {
  const empty = { data: [], error: null };
  results = {
    suggest_bank_transfers: empty, get_open_bank_transfers: empty, get_possible_duplicate_bank_lines: empty,
    get_old_pending_bank_lines: empty,
    preview_transfer_clearing_repair: { data: { accounts: [] }, error: null },
    preview_bank_feed_repair: { data: { ...preview, total: 0, rows: [] }, error: null },
    accept_bank_feed_change: { data: { action: 'reposted', needs_category: false }, error: null },
    dismiss_bank_feed_change: { data: null, error: null },
  };
  setChanges();
  vi.clearAllMocks();
  rpc.mockImplementation((name: string) => Promise.resolve(results[name]));
});

describe('nextStep', () => {
  const reasons: BankFeedReason[] = ['reconciled', 'transfer', 'expense_match', 'payroll', 'loan', 'asset', 'deposit',
    'split', 'entry_differs', 'not_posted', 'returned'];
  it.each(reasons)('gives a step for %s', (reason) => {
    expect(nextStep(change({ reason }), true)).toMatch(/\.$/);
    expect(nextStep(change({ reason, step: 'void' }), true)).toMatch(/\.$/);
  });
  it('sends only the owner to the closed month', () => {
    const row = change({ reason: 'closed_period', detail: '2026-02' });
    expect(nextStep(row, true)).toContain('February 2026 is closed. Reopen it');
    expect(nextStep(row, false)).toBe('Ask the owner to reopen February 2026.');
  });
});

describe('Changes from the bank', () => {
  it('shows both amounts and accepts the change', async () => {
    setChanges(change());
    show();
    const section = await screen.findByRole('region', { name: 'Changes from the bank' });
    expect(within(section).getByText(/100\.00.*→.*120\.00/)).toBeTruthy();
    fireEvent.click(within(section).getByRole('button', { name: /^Accept: Test line/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('accept_bank_feed_change', { p_bank_transaction_id: 't1' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('The transaction has the bank values'));
    expect(document.activeElement).toBe(section);
  });

  it('asks before it deletes a split', async () => {
    setChanges(change({ reason: 'split' }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^Accept/ }));
    expect(rpc).not.toHaveBeenCalledWith('accept_bank_feed_change', expect.anything());
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the split' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('accept_bank_feed_change', { p_bank_transaction_id: 't1' }));
  });

  it('has no Accept while a step stays, and keeps the line with an undo', async () => {
    setChanges(change({ reason: 'expense_match', can_accept: false, step: 'void' }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^Keep as is/ }));
    expect(screen.queryByRole('button', { name: /^Accept/ })).toBeNull();
    expect(screen.getByText(/canceled by the bank/)).toBeTruthy();
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    toast.success.mock.calls[0][1].action.onClick();
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('dismiss_bank_feed_change', { p_bank_transaction_id: 't1', p_undo: true }));
  });

  it('shows no buttons to a user who cannot edit', async () => {
    setChanges(change());
    show({ canEdit: false, isOwner: false });
    await screen.findByRole('region', { name: 'Changes from the bank' });
    expect(screen.queryByRole('button', { name: /Accept|Keep/ })).toBeNull();
  });

  it('shows an error with a new try', async () => {
    results.get_bank_feed_changes = { data: null, error: new Error('no') };
    show();
    const button = await screen.findByRole('button', { name: 'Try again' });
    setChanges(change());
    fireEvent.click(button);
    expect(await screen.findByRole('region', { name: 'Changes from the bank' })).toBeTruthy();
  });

  it('shows the error of a refused change', async () => {
    setChanges(change());
    results.accept_bank_feed_change = { data: null, error: new Error('Refresh the list') };
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^Accept/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The transaction did not change', { description: 'Refresh the list' }));
  });
});

describe('Older transactions', () => {
  it('shows the counts first, and runs only after the confirm', async () => {
    results.preview_bank_feed_repair = { data: preview, error: null };
    results.apply_bank_feed_repair = { data: { moved: 6, applied: 3, sent_to_review: 3, remaining: 0, next_token: '' }, error: null };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Check the older transactions' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Get a new amount: 2')).toBeTruthy();
    const button = within(dialog).getByRole('button', { name: 'Change 6 transactions' });
    expect(button).toHaveProperty('disabled', true);

    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(button);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('apply_bank_feed_repair', {
      p_restaurant_id: 'r1', p_preview_token: 'p1', p_confirm: true,
    }));
    expect((await within(dialog).findByRole('status')).textContent).toBe('3 changed. 3 need your review.');
  });

  it('does not load for a user who is not the owner', async () => {
    show({ isOwner: false });
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(5));
    expect(rpc).not.toHaveBeenCalledWith('preview_bank_feed_repair', expect.anything());
  });

  it('shows the old pending lines, but not a bank that has only held lines', async () => {
    results.get_old_pending_bank_lines = { data: [
      { connected_bank_id: 'b1', bank_name: 'Checking', line_count: 4 }, { connected_bank_id: 'b2', bank_name: 'Savings', line_count: 0 },
    ], error: null };
    show();
    expect(await screen.findByText(/4 transactions in Checking are pending/)).toBeTruthy();
    expect(screen.queryByText(/Savings/)).toBeNull();
  });
});
