import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import type { PendingOutflow, PendingOutflowMatch } from '@/types/pending-outflows';

const mutate = vi.fn();
vi.mock('@/hooks/usePendingOutflows', () => ({
  usePendingOutflowMutations: () => ({ confirmMatch: { mutate, isPending: false } }),
}));

import { MatchSuggestionCard } from '@/components/pending-outflows/MatchSuggestionCard';

const expense = {
  id: 'expense-1', category_id: 'cat-repairs', chart_account: { account_name: 'Repairs' },
} as PendingOutflow;

const match: PendingOutflowMatch = {
  pending_outflow_id: 'expense-1',
  bank_transaction_id: 'line-1',
  match_score: 90,
  amount_delta: 2.5,
  date_delta: 1,
  payee_similarity: 'Harbor Fixtures',
  line_date: '2026-03-12',
  line_amount: -250,
  line_description: 'CHECK 1204',
  category_id: 'cat-supplies',
  category_name: 'Supplies',
};

describe('MatchSuggestionCard', () => {
  beforeEach(() => mutate.mockReset());

  it('shows a line with a category, and the two categories', () => {
    render(<MatchSuggestionCard match={match} pendingOutflow={expense} />);
    expect(screen.getByText('Mar 12, 2026')).toBeInTheDocument();
    expect(screen.getByText('$250.00')).toBeInTheDocument();
    expect(screen.getByText('1 day after issue date')).toBeInTheDocument();
    expect(screen.getByText(/The categories differ/)).toHaveTextContent(
      'The bank line is in Supplies. The match changes it to Repairs.');
  });

  it('shows no category text for a line with no category', () => {
    render(<MatchSuggestionCard match={{ ...match, category_id: null, category_name: null }} pendingOutflow={expense} />);
    expect(screen.queryByText(/The categories differ/)).not.toBeInTheDocument();
  });

  it('confirms the match and does not open the expense', () => {
    const openExpense = vi.fn();
    render(
      <div onClick={openExpense} onKeyDown={openExpense}>
        <MatchSuggestionCard match={match} pendingOutflow={expense} />
      </div>,
    );
    const confirm = screen.getByRole('button', { name: 'Confirm the match with Harbor Fixtures, $250.00' });
    fireEvent.keyDown(confirm, { key: 'Enter' });
    fireEvent.click(confirm);
    expect(mutate).toHaveBeenCalledWith({ pendingOutflowId: 'expense-1', bankTransactionId: 'line-1' });
    expect(openExpense).not.toHaveBeenCalled();
  });
});
