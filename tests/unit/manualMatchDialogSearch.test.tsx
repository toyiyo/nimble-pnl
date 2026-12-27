import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';

import type { ExpenseMatchLine, PendingOutflow } from '@/types/pending-outflows';

const { rpc, confirmMatch } = vi.hoisted(() => ({ rpc: vi.fn(), confirmMatch: vi.fn() }));

vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));
vi.mock('@/hooks/usePendingOutflows', () => ({
  usePendingOutflowMutations: () => ({ confirmMatch: { mutateAsync: confirmMatch, isPending: false } }),
}));

import { ManualMatchDialog } from '@/components/pending-outflows/ManualMatchDialog';

const expense = {
  id: 'expense-1',
  vendor_name: 'Harbor Fixtures',
  amount: 250,
  issue_date: '2026-03-10',
  category_id: 'cat-repairs',
  chart_account: { account_name: 'Repairs' },
} as PendingOutflow;

function line(id: string, overrides: Partial<ExpenseMatchLine> = {}): ExpenseMatchLine {
  return {
    bank_transaction_id: id,
    line_date: '2026-03-12',
    amount: -250,
    payee: `Payee ${id}`,
    description: null,
    institution_name: 'Test Bank',
    category_id: null,
    category_name: null,
    has_loan_or_asset: false,
    total_count: 1,
    ...overrides,
  };
}

const answer = (lines: ExpenseMatchLine[]) => ({ data: lines, error: null });

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ManualMatchDialog isOpen onClose={vi.fn()} pendingOutflow={expense} restaurantId="rest-1" />
    </QueryClientProvider>,
  );
}

// jsdom has no layout. The virtualizer shows rows only when the list has a height.
let offsetHeight: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  rpc.mockReset();
  confirmMatch.mockReset().mockResolvedValue({});
  offsetHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800);
});
afterEach(() => offsetHeight.mockRestore());

describe('ManualMatchDialog search', () => {
  it('shows the lines in the order of the server, with the day of the server', async () => {
    rpc.mockResolvedValue(answer([
      line('b', { line_date: '2026-01-15', total_count: 2 }),
      line('a', { total_count: 2 }),
    ]));
    renderDialog();

    const rows = await screen.findAllByRole('button', { name: /Payee/ });
    expect(rows[0]).toHaveTextContent('Payee b');
    expect(rows[0]).toHaveTextContent('Jan 15, 2026');
    expect(rows[1]).toHaveTextContent('Payee a');
    expect(screen.getByText('2 lines')).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith('search_expense_match_lines', {
      p_pending_outflow_id: 'expense-1', p_search: '', p_limit: 50,
    });
  });

  it('sends the search to the server one time after the last key', async () => {
    rpc.mockResolvedValue(answer([line('a')]));
    const user = userEvent.setup();
    renderDialog();
    await screen.findByRole('button', { name: /Payee a/ });

    rpc.mockResolvedValue(answer([line('old')]));
    await user.type(screen.getByLabelText('Search transactions'), 'harbor ');
    expect(await screen.findByRole('button', { name: /Payee old/ })).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenLastCalledWith('search_expense_match_lines', expect.objectContaining({ p_search: 'harbor' }));
  });

  it('says that more lines exist and reads more on request', async () => {
    rpc.mockResolvedValue(answer([line('a', { total_count: 1240 })]));
    const user = userEvent.setup();
    renderDialog();

    expect(await screen.findByText('Showing 1 of 1,240 lines.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() =>
      expect(rpc).toHaveBeenLastCalledWith('search_expense_match_lines', expect.objectContaining({ p_limit: 100 })));
    // The list stays on the screen during the read.
    expect(screen.getByRole('button', { name: /Payee a/ })).toBeInTheDocument();
  });

  it('tells the person to search after 500 lines', async () => {
    rpc.mockResolvedValue(answer(Array.from({ length: 500 }, (_, i) => line(`l${i}`, { total_count: 1240 }))));
    renderDialog();
    expect(await screen.findByText('Showing 500 of 1,240 lines. Search to find the other lines.')).toBeInTheDocument();
  });

  it('shows an error with a second try', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: new Error('offline') }).mockResolvedValue(answer([line('a')]));
    const user = userEvent.setup();
    renderDialog();
    expect(await screen.findByRole('alert')).toHaveTextContent('The bank lines did not load.');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: /Payee a/ })).toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    rpc.mockResolvedValue(answer([]));
    renderDialog();
    expect(await screen.findByText('No transactions can match this expense')).toBeInTheDocument();
  });

  it('does not match a selected line that left the results', async () => {
    rpc.mockResolvedValue(answer([line('a')]));
    const user = userEvent.setup();
    renderDialog();
    await user.click(await screen.findByRole('button', { name: /Payee a/ }));
    expect(screen.getByRole('button', { name: 'Confirm Match' })).toBeEnabled();

    rpc.mockResolvedValue(answer([line('other')]));
    await user.type(screen.getByLabelText('Search transactions'), 'x');
    await screen.findByRole('button', { name: /Payee other/ });
    expect(screen.getByRole('button', { name: 'Confirm Match' })).toBeDisabled();
  });
});

describe('ManualMatchDialog categories', () => {
  it('shows the two categories before the match when they differ', async () => {
    rpc.mockResolvedValue(answer([line('a', { category_id: 'cat-supplies', category_name: 'Supplies' })]));
    const user = userEvent.setup();
    renderDialog();
    await user.click(await screen.findByRole('button', { name: /Payee a/ }));

    expect(screen.getByText(/The categories differ/)).toHaveTextContent(
      'The bank line is in Supplies. The match changes it to Repairs.');
    expect(screen.queryByText(/loan payment/)).not.toBeInTheDocument();
    expect(confirmMatch).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Confirm Match' }));
    expect(confirmMatch).toHaveBeenCalledWith(expect.objectContaining({ bankTransactionId: 'a' }));
  });

  it('says that the match ends a loan payment or an asset purchase', async () => {
    rpc.mockResolvedValue(answer([line('a', { category_id: 'cat-oven', category_name: 'Equipment', has_loan_or_asset: true })]));
    const user = userEvent.setup();
    renderDialog();
    await user.click(await screen.findByRole('button', { name: /Payee a/ }));
    expect(screen.getByText(/The match ends that record/)).toBeInTheDocument();
  });

  it.each([
    ['the same category', { category_id: 'cat-repairs', category_name: 'Repairs' }],
    ['no category', {}],
  ])('shows no text for a line with %s', async (_, overrides) => {
    rpc.mockResolvedValue(answer([line('a', overrides)]));
    const user = userEvent.setup();
    renderDialog();
    await user.click(await screen.findByRole('button', { name: /Payee a/ }));
    expect(screen.queryByText(/The categories differ/)).not.toBeInTheDocument();
  });
});
