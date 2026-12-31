import React, { type ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BankFeedRepairDialog } from '@/components/banking/BankFeedRepairDialog';
import { BankReviewPanel } from '@/components/banking/BankReviewPanel';
import type { BankFeedChange, BankFeedRepairPreview } from '@/hooks/useBankFeed';

import { bankFeedChange as change } from '../helpers/bankFeedChange';

const rpc = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));
vi.mock('sonner', () => ({ toast }));

// The database compares these values with the change that it has now.
const SEEN = { p_bank_transaction_id: 't1', p_new_status: 'posted', p_new_amount: -120 };

let results: Record<string, { data: unknown; error: unknown }>;

const setChanges = (...rows: BankFeedChange[]) => {
  results.get_bank_feed_changes = { data: { total: rows.length, rows }, error: null };
};
function show(props: { isOwner?: boolean; canEdit?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const panel: ReactNode = <BankReviewPanel restaurantId="r1" isOwner canEdit {...props} />;
  return { client, ...render(<QueryClientProvider client={client}>{panel}</QueryClientProvider>) };
}
const preview = {
  token: 'p1', total: 6, swap_count: 1, amount_count: 2, status_count: 0, review_count: 3,
  rows: [{ bank_transaction_id: 't9', entry_date: '2026-03-05', description: 'Old line', bank_name: 'Test Bank',
    amount: -70, new_amount: -84, result: 'amount', copy_date: null, copy_description: null }],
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

describe('Changes from the bank', () => {
  it('shows both amounts and accepts the change', async () => {
    setChanges(change());
    show();
    const section = await screen.findByRole('region', { name: 'Changes from the bank' });
    expect(within(section).getByText(/100\.00.*→.*120\.00/)).toBeTruthy();
    fireEvent.click(within(section).getByRole('button', { name: /^Accept: Test line/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('accept_bank_feed_change', { ...SEEN, p_split_key: undefined, p_copy_id: undefined }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('The transaction has the bank values'));
    expect(document.activeElement).toBe(section);
  });

  it('asks before it deletes a split', async () => {
    setChanges(change({ reason: 'split', split_key: 'k1' }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^Accept/ }));
    expect(rpc).not.toHaveBeenCalledWith('accept_bank_feed_change', expect.anything());
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the split' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('accept_bank_feed_change', { ...SEEN, p_split_key: 'k1', p_copy_id: undefined }));
  });

  it('gives the focus back when the user cancels the dialog', async () => {
    setChanges(change({ reason: 'split', split_key: 'k1' }));
    show();
    const accept = await screen.findByRole('button', { name: /^Accept/ });
    accept.focus();
    fireEvent.click(accept);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(accept));
    expect(rpc).not.toHaveBeenCalledWith('accept_bank_feed_change', expect.anything());
  });

  it('closes the split dialog when its change goes away, and it stays closed', async () => {
    setChanges(change({ reason: 'split', split_key: 'k1' }));
    const { client } = show();
    fireEvent.click(await screen.findByRole('button', { name: /^Accept/ }));
    await screen.findByRole('dialog');
    setChanges();
    await client.refetchQueries({ queryKey: ['bank-feed-changes'] });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    setChanges(change({ reason: 'split' }), change({ bank_transaction_id: 't2', description: 'Second line' }));
    await client.refetchQueries({ queryKey: ['bank-feed-changes'] });
    await screen.findByRole('region', { name: 'Changes from the bank' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes the split dialog when a different user changes the split', async () => {
    setChanges(change({ reason: 'split', split_key: 'k1' }));
    const { client } = show();
    fireEvent.click(await screen.findByRole('button', { name: /^Accept/ }));
    await screen.findByRole('dialog');
    setChanges(change({ reason: 'split', split_key: 'k2' }));
    await client.refetchQueries({ queryKey: ['bank-feed-changes'] });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it.each(['Accept', 'Keep as is'])('keeps the focus after %s on the last change', async (action) => {
    setChanges(change());
    show();
    const button = await screen.findByRole('button', { name: new RegExp(`^${action}`) });
    setChanges();
    button.focus();
    fireEvent.click(button);
    const done = await screen.findByText('No change from the bank waits for you now.');
    await waitFor(() => expect(document.activeElement).toBe(done));
  });

  it('does not take the focus from a control outside the list', async () => {
    setChanges(change(), change({ bank_transaction_id: 't2', description: 'Second line' }));
    show();
    const [keep] = await screen.findAllByRole('button', { name: /^Keep as is/ });
    const other = document.body.appendChild(document.createElement('button'));
    try {
      keep.focus();
      fireEvent.click(keep);
      other.focus();
      await waitFor(() => expect(toast.success).toHaveBeenCalled());
      expect(document.activeElement).toBe(other);
    } finally {
      other.remove();
    }
  });

  it('has no Accept while a step stays, and keeps the line with an undo', async () => {
    setChanges(change({ reason: 'expense_match', can_accept: false, step: 'void' }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^Keep it/ }));
    expect(screen.queryByRole('button', { name: /^(Accept|Take it out)/ })).toBeNull();
    expect(screen.getByText(/canceled by the bank/)).toBeTruthy();
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    toast.success.mock.calls[0][1].action.onClick();
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('dismiss_bank_feed_change', { ...SEEN, p_undo: true }));
  });

  it('takes a canceled line out only after a confirm', async () => {
    setChanges(change({ reason: 'no_copy', step: 'void', new_status: 'void', new_amount: -100 }));
    results.accept_bank_feed_change = { data: { action: 'excluded', needs_category: false }, error: null };
    show();
    expect(await screen.findByRole('button', { name: /^Keep it: Test line/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Take it out: Test line/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Take this transaction out of your books' });
    expect(within(dialog).getByText(/You cannot undo this/)).toBeTruthy();
    expect(rpc).not.toHaveBeenCalledWith('accept_bank_feed_change', expect.anything());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take it out' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('accept_bank_feed_change',
      { p_bank_transaction_id: 't1', p_new_status: 'void', p_new_amount: -100, p_split_key: undefined, p_copy_id: undefined }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('The transaction is out of your books'));
  });

  it('lets the user select one of two copies', async () => {
    setChanges(change({ reason: 'copy_choice', step: 'void', new_status: 'void', new_amount: -100, can_accept: false, copies: [
      { id: 'c1', entry_date: '2026-03-04', description: 'Copy one' }, { id: 'c2', entry_date: '2026-03-07', description: 'Copy two' },
    ] }));
    results.accept_bank_feed_change = { data: { action: 'swapped', needs_category: false }, error: null };
    show();
    const copies = await screen.findByRole('list', { name: 'Copies of Test line' });
    expect(within(copies).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Mar 4, 2026 Copy oneUse this copy', 'Mar 7, 2026 Copy twoUse this copy',
    ]);
    expect(screen.queryByRole('button', { name: /^Take it out/ })).toBeNull();
    fireEvent.click(within(copies).getByRole('button', { name: 'Use this copy: Mar 7, 2026 Copy two' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('accept_bank_feed_change', expect.objectContaining({ p_copy_id: 'c2' })));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('The good copy is in your books now', { description: 'Your totals did not change.' }));
  });

  it('shows the copies with no buttons to a user who cannot edit', async () => {
    setChanges(change({ reason: 'copy_ready', step: 'void', can_accept: false, copies: [{ id: 'c1', entry_date: '2026-03-04', description: 'Copy one' }] }));
    show({ canEdit: false, isOwner: false });
    expect(await screen.findByText(/Copy one/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Use this copy/ })).toBeNull();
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
    // The dialog reads the report again, so the token is new.
    const reads = () => rpc.mock.calls.filter(([name]) => name === 'preview_bank_feed_repair').length;
    await waitFor(() => expect(reads()).toBe(2));
    expect(within(dialog).getByRole('list', { name: 'Groups of this report' }).textContent).toBe(
      'Swap to the good copy: 1The bank canceled the copy in your books. The good copy takes its place. Your totals do not change.'
      + 'Get a new amount: 2The bank changed the amount. Your books get the new amount.'
      + 'Needs your decision: 3Nothing changes now. You decide each one in the list "Changes from the bank".');
    const button = within(dialog).getByRole('button', { name: 'Continue with 6 transactions' });
    expect(button).toHaveProperty('disabled', true);

    fireEvent.click(within(dialog).getByRole('checkbox'));
    await waitFor(() => expect(button).toHaveProperty('disabled', false));
    fireEvent.click(button);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('apply_bank_feed_repair', {
      p_restaurant_id: 'r1', p_preview_token: 'p1', p_confirm: true,
    }));
    expect((await within(dialog).findByRole('status')).textContent).toBe('3 changed. 3 need your decision.');
  });

  it('needs a new confirm when the report changes', async () => {
    const props = { restaurantId: 'r1', isFetching: false, onClose: vi.fn() };
    const client = new QueryClient();
    const dialogOf = (token: string) => (
      <QueryClientProvider client={client}>
        <BankFeedRepairDialog {...props} preview={{ ...preview, token } as BankFeedRepairPreview} />
      </QueryClientProvider>
    );
    const { rerender } = render(dialogOf('p1'));
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('button', { name: /^Continue with 6/ })).toHaveProperty('disabled', false);
    rerender(dialogOf('p2'));
    expect(screen.getByRole('button', { name: /^Continue with 6/ })).toHaveProperty('disabled', true);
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

describe('BankFeedRepairDialog', () => {
  it('says that the books do not change', () => {
    const facts = { ...preview, total: 1, swap_count: 0, amount_count: 0, status_count: 1, review_count: 0,
      rows: [{ ...preview.rows[0], result: 'facts' }] } as BankFeedRepairPreview;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BankFeedRepairDialog restaurantId="r1" preview={facts} isFetching={false} onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole('list', { name: 'Groups of this report' }).textContent).toBe(
      'Status only: 1We save the values of the bank. Your books do not change.');
    expect(screen.getByText(/Test Bank · Status only/)).toBeTruthy();
  });

  it('shows the good copy of a swap', () => {
    const swap = { ...preview, total: 1, swap_count: 1, amount_count: 0, review_count: 0, rows: [
      { ...preview.rows[0], new_amount: -70, result: 'swap', copy_date: '2026-03-07', copy_description: 'Good line' }] } as BankFeedRepairPreview;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BankFeedRepairDialog restaurantId="r1" preview={swap} isFetching={false} onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/Swap to the good copy: Mar 7, 2026 Good line/)).toBeTruthy();
  });
});
